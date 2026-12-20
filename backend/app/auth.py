"""인증.

Stage 1: Discord OAuth 스캐폴드 + DEV_LOGIN 바이패스.
Stage 5에서 Discord OAuth 실제 활성화.
"""
from __future__ import annotations

from decimal import Decimal

from fastapi import Depends, HTTPException, Request, status
from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import CashLedger, User

SESSION_COOKIE = "pt_session"
SESSION_MAX_AGE = 60 * 60 * 24 * 14  # 14 days


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.SECRET_KEY, salt="pt-session-v1")


# 관리자 ID/PW 로그인 계정의 가상 discord_id (Discord 19자리 숫자와 충돌 안 함)
ADMIN_DISCORD_ID = "admin:local"


def make_session_token(user_id: int, version: int = 0) -> str:
    return _serializer().dumps({"uid": user_id, "v": version})


def read_session_token(token: str) -> tuple[int, int] | None:
    """(user_id, 세션 버전). 버전이 없는 예전 토큰은 0."""
    try:
        data = _serializer().loads(token, max_age=SESSION_MAX_AGE)
        return int(data["uid"]), int(data.get("v", 0))
    except (BadSignature, KeyError, ValueError, TypeError):
        return None


def admin_login_enabled() -> bool:
    pw = settings.ADMIN_PASSWORD
    return len(pw) >= 12 and not pw.startswith("change-me")


def is_admin_now(user: User) -> bool:
    """지금 설정 기준 관리자인지. DB의 is_admin은 로그인 때만 갱신돼서, 설정에서 빼도
    기존 세션이 최대 14일 관리자 API를 쓸 수 있었다 → 요청마다 다시 판단한다."""
    if user.discord_id in settings.admin_discord_ids:
        return True
    if user.discord_id == ADMIN_DISCORD_ID:
        return admin_login_enabled()
    return bool(settings.DEV_LOGIN and user.is_admin)  # DEV 로그인 사용자 (개발용)


def get_or_create_user(
    db: Session,
    *,
    discord_id: str,
    username: str,
    avatar_url: str | None = None,
) -> User:
    """Discord ID 기반 upsert. 신규면 초기 자본금 지급."""
    user = db.query(User).filter(User.discord_id == discord_id).first()
    if user:
        # 프로필 갱신
        if user.username != username or user.avatar_url != avatar_url:
            user.username = username
            user.avatar_url = avatar_url
        # 관리자 동기화
        user.is_admin = discord_id in settings.admin_discord_ids
        db.commit()
        return user

    # 신규 가입
    is_admin = discord_id in settings.admin_discord_ids
    initial_cash = Decimal(settings.INITIAL_CASH_KRW)
    user = User(
        discord_id=discord_id,
        username=username,
        avatar_url=avatar_url,
        cash_krw=initial_cash,
        cash_usd=Decimal("0"),
        is_admin=is_admin,
    )
    db.add(user)
    db.flush()  # user.id 확보

    db.add(
        CashLedger(
            user_id=user.id,
            currency="KRW",
            amount=initial_cash,
            reason="INITIAL",
            memo="신규가입 초기 자본금",
        )
    )
    db.commit()
    db.refresh(user)
    return user


def current_user(
    request: Request,
    db: Session = Depends(get_db),
) -> User:
    """세션 쿠키에서 사용자 추출. 없으면 401."""
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="not authenticated")
    parsed = read_session_token(token)
    if parsed is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid session")
    uid, version = parsed
    user = db.get(User, uid)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="user gone")
    if version != (user.session_version or 0):
        # 로그아웃으로 폐기된 세션
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="session expired")
    return user


def admin_required(user: User = Depends(current_user)) -> User:
    if not is_admin_now(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="admin only")
    return user
