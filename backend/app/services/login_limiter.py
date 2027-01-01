"""Slow down password guessing.

Counts attempts in Redis so the limit survives a restart, and falls back to memory if Redis
is missing. A successful login takes its own attempt back out of the count.
"""
import logging
import threading
import time

import redis

from app.config import settings

logger = logging.getLogger(__name__)

PER_ACCOUNT_AND_ADDRESS = (5, 15 * 60)
PER_ADDRESS = (20, 15 * 60)
# Catches guessing spread over many addresses. Only tunnel traffic counts towards it, so a
# stranger cannot use it to lock staff out on the farm network.
PER_ACCOUNT_FROM_TUNNEL = (30, 60 * 60)


class LoginLimiter:
    def __init__(self):
        self._lock = threading.Lock()
        self._memory = {}
        self._redis = None
        if settings.redis_url:
            self._redis = redis.Redis.from_url(
                settings.redis_url, socket_timeout=1, socket_connect_timeout=1
            )

    def reset(self):
        """Forget all counts and stop using Redis. For tests."""
        self._redis = None
        self._memory = {}

    def _add(self, key: str, amount: int, window: int) -> int:
        if self._redis is not None:
            try:
                pipe = self._redis.pipeline()
                pipe.set(key, 0, ex=window, nx=True)
                pipe.incrby(key, amount)
                return pipe.execute()[1]
            except redis.RedisError as error:
                logger.warning(f"Login limiter cannot reach Redis, counting in memory: {error}")
        now = time.monotonic()
        with self._lock:
            # Drop expired entries so random addresses cannot grow this without bound.
            if len(self._memory) > 10_000:
                self._memory = {k: v for k, v in self._memory.items() if v[1] > now}
            count, expires = self._memory.get(key, (0, now + window))
            if expires <= now:
                count, expires = 0, now + window
            self._memory[key] = (count + amount, expires)
            return count + amount

    def spend(self, key: str, amount: int, limit: int, window: int) -> bool:
        """The same counting for another limit. What is refused is not counted."""
        if self._add(key, amount, window) <= limit:
            return True
        self._add(key, -amount, window)
        return False

    def _keys(self, email: str, address: str, tunnel: bool):
        email = email.strip().lower()
        yield f"login:pair:{email}:{address}", PER_ACCOUNT_AND_ADDRESS
        yield f"login:address:{address}", PER_ADDRESS
        if tunnel:
            yield f"login:account:{email}", PER_ACCOUNT_FROM_TUNNEL

    def allow(self, email: str, address: str, tunnel: bool) -> bool:
        """Count this attempt and say whether it may proceed."""
        # A list, not a generator, so every counter is bumped even after one has tripped.
        results = [
            self._add(key, 1, window) <= limit
            for key, (limit, window) in self._keys(email, address, tunnel)
        ]
        return all(results)

    def succeeded(self, email: str, address: str, tunnel: bool):
        """Take a successful login back out of the counts."""
        for key, (_, window) in self._keys(email, address, tunnel):
            self._add(key, -1, window)


login_limiter = LoginLimiter()
