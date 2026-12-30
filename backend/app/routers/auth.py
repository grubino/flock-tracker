from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session
import logging

from app.database.database import get_db
from app.schemas.auth import UserCreate, UserLogin, AuthResponse, UserResponse, Token
from app.services.auth import (
    authenticate_user,
    create_access_token,
    create_user,
    get_current_active_user,
    ACCESS_TOKEN_EXPIRE_MINUTES
)
from app.models.user import User, UserRole
from app.services.login_limiter import login_limiter
from app.tunnel import client_ip, is_tunnel

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/auth",
    tags=["authentication"],
    responses={404: {"description": "Not found"}},
)


@router.post("/register", response_model=AuthResponse)
async def register(user_data: UserCreate, db: Session = Depends(get_db)):
    """Register a new user. Self-registered accounts are always customers."""
    try:
        # Create user
        user = create_user(
            db=db,
            email=user_data.email,
            name=user_data.name,
            password=user_data.password,
            role=UserRole.customer
        )

        # Create access token
        access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
        access_token = create_access_token(
            data={"sub": user.email, "role": user.role.value}, expires_delta=access_token_expires
        )

        # Return user data and token
        return AuthResponse(
            user=UserResponse.model_validate(user),
            token=access_token
        )

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to create user"
        )


def check_login(user_credentials: UserLogin, request: Request, db: Session) -> User:
    """Return the account for these credentials, or raise."""
    email, address, tunnel = user_credentials.email, client_ip(request), is_tunnel(request.scope)

    if not login_limiter.allow(email, address, tunnel):
        logger.warning(f"Too many login attempts for {email} from {address}")
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts. Wait 15 minutes and try again.",
        )

    user = authenticate_user(db, email, user_credentials.password)
    # One answer for every refusal, so it gives nothing away.
    if not user or not user.is_active or (tunnel and user.role == UserRole.customer):
        logger.warning(f"Failed login attempt for {email} from {address}")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    login_limiter.succeeded(email, address, tunnel)
    return user


# Plain functions, not async: bcrypt is deliberately slow and would stall the event loop.
@router.post("/login", response_model=AuthResponse)
def login(user_credentials: UserLogin, request: Request, db: Session = Depends(get_db)):
    """Login with email and password"""
    user = check_login(user_credentials, request, db)

    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": user.email, "role": user.role.value}, expires_delta=access_token_expires
    )

    return AuthResponse(
        user=UserResponse.model_validate(user),
        token=access_token
    )


@router.get("/me", response_model=UserResponse)
async def read_users_me(current_user: User = Depends(get_current_active_user)):
    """Get current user information"""
    return UserResponse.model_validate(current_user)


@router.post("/token", response_model=Token)
def login_for_access_token(user_credentials: UserLogin, request: Request, db: Session = Depends(get_db)):
    """Login endpoint that returns just the token (for OAuth2 compatibility)"""
    user = check_login(user_credentials, request, db)
    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": user.email, "role": user.role.value}, expires_delta=access_token_expires
    )
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/refresh", response_model=Token)
async def refresh_access_token(current_user: User = Depends(get_current_active_user)):
    """Refresh the access token for the current user"""
    logger.debug(f"Token refresh requested for user: {current_user.email}")

    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": current_user.email, "role": current_user.role.value},
        expires_delta=access_token_expires
    )

    logger.debug(f"New token issued for user: {current_user.email}")
    return {"access_token": access_token, "token_type": "bearer"}