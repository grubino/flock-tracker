from pydantic import BaseModel, EmailStr, Field
from typing import Optional
from datetime import datetime
from app.models.user import UserRole


class UserBase(BaseModel):
    email: EmailStr
    name: str
    picture: Optional[str] = None
    role: UserRole = UserRole.customer


class UserCreate(BaseModel):
    """Public self-registration payload.

    Deliberately has no ``role`` field: anyone can call /auth/register, so the role is
    never taken from the request (a ``role`` sent by a client is ignored). New accounts
    are always customers; an admin promotes them via PATCH /admin/users/{id}/role.
    """
    email: EmailStr
    name: str
    password: str = Field(min_length=12, max_length=128)
    picture: Optional[str] = None


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class UserResponse(UserBase):
    id: int
    provider: str
    is_active: bool
    is_verified: bool
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class Token(BaseModel):
    access_token: str
    token_type: str


class TokenData(BaseModel):
    email: Optional[str] = None
    role: Optional[UserRole] = None
    pwd: Optional[str] = None  # which password the token was issued under


class AuthResponse(BaseModel):
    user: UserResponse
    token: str