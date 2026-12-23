"""시장 조회 API.

- GET /market/search?q=...        종목명/코드 검색
- GET /market/quote/{market}/{code}  현재가 (보유/관심이면 DB, 아니면 on-demand)
- GET /market/status               시장별 개장 여부
- POST /market/symbols/sync        (admin) 수동 동기화
"""
from __future__ import annotations

import asyncio
import json
import time
from collections import deque
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from loguru import logger
from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..auth import admin_required
from ..db import get_db
from ..models import Price, Symbol, User
from ..services.industries import industries as industries_svc
from ..services.industries import industry_label
from ..services.market_calendar import is_market_open, next_open
from ..services.coin_logos import coin_logos as coin_logos_svc
from ..services.history import get_history, get_tail
from ..services.popular import popular as popular_svc
from ..services.quotes import get_quote
from ..services.sources import toss as _toss
from ..services.sources import upbit as _upbit
from ..services.symbol_sync import sync_all

router = APIRouter(prefix="/market", tags=["market"])

# --- 거래비율(호가 잔량 근사) 캐시 ------------------------------------
# 종목별 매수/매도 호가 총잔량 비율. 응답을 막지 않도록 캐시만 즉시 반환하고
# 만료분은 백그라운드로 갱신한다. (Toss "거래 비율"의 근사)
_ratio_cache: dict[str, tuple[float, float | None]] = {}
_RATIO_TTL = 60.0
_RATIO_CACHE_PATH = Path("/data/ratio_cache.json")
_last_ratio_save = 0.0


def _load_ratio_cache() -> None:
    """재시작(재빌드) 후에도 거래비율이 바로 뜨도록 디스크에서 복원(값은 stale)."""
    try:
        if not _RATIO_CACHE_PATH.exists():
            return
        with open(_RATIO_CACHE_PATH, encoding="utf-8") as f:
            d = json.load(f)
        for k, arr in d.items():
            _ratio_cache[k] = (float(arr[0]), arr[1])
    except Exception:
        pass


def _save_ratio_cache() -> None:
    global _last_ratio_save
    now = time.time()
    if now - _last_ratio_save < 20:  # 디바운스 (I/O 과다 방지)
        return
    _last_ratio_save = now
    try:
        _RATIO_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = _RATIO_CACHE_PATH.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({k: [ts, v] for k, (ts, v) in _ratio_cache.items()}, f)
        tmp.replace(_RATIO_CACHE_PATH)
    except Exception:
        pass


_load_ratio_cache()


def _store_ratio(code: str, r: float | None) -> None:
    """거래비율 캐시 저장. 일시적 실패(None)로 기존 값을 지우지 않는다(깜빡임 방지)."""
    prev = _ratio_cache.get(code)
    if r is None and prev and prev[1] is not None:
        _ratio_cache[code] = (time.time(), prev[1])  # 이전 값 유지
    else:
        _ratio_cache[code] = (time.time(), r)
    _save_ratio_cache()


def _ratio_stale(code: str, now: float) -> bool:
    """갱신 필요 여부. 실패/빈값(None)은 짧게(15s) 재시도, 정상값은 _RATIO_TTL."""
    e = _ratio_cache.get(code)
    if not e:
        return True
    ts, val = e
    return now - ts >= (_RATIO_TTL if val is not None else 15.0)


# 갱신 중인 종목(대기열에 있거나 조회 중) — 목록 폴링(5초)마다 같은 종목이 중복으로 쌓이는 것을 막는다.
_ratio_inflight: set[str] = set()

# 거래비율(Toss 호가) 갱신 대기열 + 공유 작업자 2개.
# - 동시 조회는 작업자 수(2)로 고정 — Toss 요청 슬롯(4)을 다 차지하면 종목 상세의
#   호가/체결 조회가 그 뒤에 줄 서서 수 초씩 밀린다.
# - 우선순위: 화면 요청 중 한 번도 받은 적 없는 종목(hi) → 나머지(lo: 시작 시 사전 조회,
#   이미 값이 있는 종목의 주기 갱신). 빈 캐시에서 사전 조회 200종목이 화면을 막지 않게 한다.
_RATIO_WORKERS = 2
_ratio_hi: deque[str] = deque()
_ratio_lo: deque[str] = deque()
_ratio_wake: asyncio.Event | None = None
_ratio_worker_tasks: list[asyncio.Task] = []


async def _ratio_fetch(code: str) -> None:
    try:
        ob = await _toss.fetch_orderbook(code)
    except Exception:
        ob = None
    r: float | None = None
    if ob:
        bids = sum(x.get("volume") or 0 for x in ob.get("bids", []))
        asks = sum(x.get("volume") or 0 for x in ob.get("asks", []))
        tot = bids + asks
        r = (bids / tot) if tot > 0 else None
    _store_ratio(code, r)


async def _ratio_worker() -> None:
    assert _ratio_wake is not None
    while True:
        if _ratio_hi:
            code = _ratio_hi.popleft()
        elif _ratio_lo:
            code = _ratio_lo.popleft()
        else:
            _ratio_wake.clear()
            await _ratio_wake.wait()
            continue
        try:
            await _ratio_fetch(code)
        except Exception:
            pass
        finally:
            _ratio_inflight.discard(code)


def _spawn_ratio_refresh(codes: list[str], *, background: bool = False) -> None:
    """만료된 종목을 거래비율 갱신 대기열에 넣는다. background=True면 낮은 우선순위."""
    global _ratio_wake
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _ratio_wake is None:
        _ratio_wake = asyncio.Event()
    now = time.time()
    added = False
    for c in codes:
        if not _ratio_stale(c, now):
            continue
        high = not background and c not in _ratio_cache
        if c in _ratio_inflight:
            # 사전 조회로 낮은 순위에 대기 중인데 화면이 지금 필요로 하면 앞으로 당긴다.
            if high and c in _ratio_lo:
                _ratio_lo.remove(c)
                _ratio_hi.append(c)
            continue
        _ratio_inflight.add(c)
        (_ratio_hi if high else _ratio_lo).append(c)
        added = True
    _ratio_worker_tasks[:] = [t for t in _ratio_worker_tasks if not t.done()]
    while len(_ratio_worker_tasks) < _RATIO_WORKERS:
        _ratio_worker_tasks.append(loop.create_task(_ratio_worker()))
    if added or _ratio_hi:
        _ratio_wake.set()


def _spawn_upbit_ratio_refresh(codes: list[str]) -> None:
    """코인 거래비율 — Upbit 호가 총잔량 비율(배치, 저렴). 30s 캐시."""
    now = time.time()
    need = [c for c in codes if c not in _ratio_inflight and _ratio_stale(c, now)]
    if not need:
        return
    _ratio_inflight.update(need)

    async def _go() -> None:
        try:
            ratios = await _upbit.fetch_orderbook_ratios(need)
            for c in need:
                _store_ratio(c, ratios.get(c))
        finally:
            _ratio_inflight.difference_update(need)

    try:
        asyncio.get_running_loop().create_task(_go())
    except RuntimeError:
        _ratio_inflight.difference_update(need)


@router.get("/search")
def search(
    q: str = Query(min_length=1, max_length=50),
    limit: int = 30,
    db: Session = Depends(get_db),
) -> list[dict]:
    """종목 검색.

    - 한/영문 검색 모두 대응 (Symbol 한글명 + 영문 alias)
    - 매칭 우선순위: 코드 정확일치 > 이름 prefix > 코드/이름 부분일치
    - Unicode NFC 정규화로 macOS NFD 입력도 매칭
    """
    import unicodedata
    from ..services.search_aliases import EN_TO_CODE

    qn = unicodedata.normalize("NFC", q.strip())
    if not qn:
        return []
    like = f"%{qn}%"
    starts = f"{qn}%"

    # 1) 영문 alias → code 변환 (한 단어 검색만)
    alias_codes: set[str] = set()
    qn_lower = qn.lower()
    for alias, code in EN_TO_CODE.items():
        if alias in qn_lower:
            alias_codes.add(code)

    base = db.query(Symbol).filter(Symbol.is_active)
    # OR 조건: 코드/이름 ilike OR alias code 매칭
    conds = [Symbol.code.ilike(like), Symbol.name.ilike(like)]
    if alias_codes:
        conds.append(Symbol.code.in_(list(alias_codes)))
    rows = base.filter(or_(*conds)).limit(200).all()

    # 시드 자가복구 — DB 동기화 실패 시에도 시드는 검색되도록 즉시 insert
    from ..services.sources.kr_seeds import KR_SEEDS
    from ..services.sources.us_seeds import US_SEEDS

    seen_keys = {(s.market, s.code) for s in rows}
    added: list[Symbol] = []
    for code, name, asset_type, sector in KR_SEEDS:
        if ("KRX", code) in seen_keys:
            continue
        if qn in name or qn in code or qn_lower in name.lower():
            s = Symbol(
                code=code, name=name, market="KRX",
                asset_type=asset_type, currency="KRW", sector=sector,
                is_active=True,
            )
            db.add(s)
            try:
                db.commit()
                db.refresh(s)
                added.append(s)
            except Exception:
                db.rollback()
    for code, name, mkt, asset_type in US_SEEDS:
        if (mkt, code) in seen_keys:
            continue
        nl = name.lower()
        if qn in name or qn_lower == code.lower() or qn_lower in nl:
            s = Symbol(
                code=code, name=name, market=mkt,
                asset_type=asset_type, currency="USD",
                is_active=True,
            )
            db.add(s)
            try:
                db.commit()
                db.refresh(s)
                added.append(s)
            except Exception:
                db.rollback()
    rows.extend(added)

    # 우선순위 점수: 코드 정확>이름 정확>코드 prefix>이름 prefix>코드 부분>이름 부분>alias>기타
    def score(s: Symbol) -> tuple:
        cl = s.code.lower()
        nl = s.name.lower()
        if cl == qn_lower:
            return (0, 0, s.market, s.code)
        if nl == qn_lower:
            return (1, 0, s.market, s.code)
        if cl.startswith(qn_lower):
            return (2, len(cl), s.market, s.code)
        if nl.startswith(qn_lower):
            return (3, len(nl), s.market, s.code)
        if qn_lower in cl:
            return (4, len(cl), s.market, s.code)
        if qn_lower in nl:
            return (5, len(nl), s.market, s.code)
        if s.code in alias_codes:
            return (6, 0, s.market, s.code)
        return (9, 0, s.market, s.code)

    rows.sort(key=score)
    rows = rows[:limit]

    # 시드와 이름이 다르면 한글명으로 보정
    dirty = False
    for s in rows:
        seed = _seed_name(s.market, s.code)
        if seed and s.name != seed:
            s.name = seed
            dirty = True
    if dirty:
        try:
            db.commit()
        except Exception:
            db.rollback()
    return [
        {
            "id": s.id,
            "code": s.code,
            "name": s.name,
            "market": s.market,
            "asset_type": s.asset_type,
            "currency": s.currency,
        }
        for s in rows
    ]


def _seed_name(market: str, code: str) -> str | None:
    """DB가 비어 있어도 시드에서 한글 이름을 가져오는 fallback."""
    if market == "KRX":
        from ..services.sources.kr_seeds import KR_SEEDS
        for c, n, _, _ in KR_SEEDS:
            if c == code:
                return n
    elif market in ("NASDAQ", "NYSE", "AMEX"):
        from ..services.sources.us_seeds import US_SEEDS
        for c, n, _, _ in US_SEEDS:
            if c == code:
                return n
    elif market == "UPBIT":
        # 업비트 시드는 별도 없음 (API에서 동기화)
        return None
    return None


@router.get("/quote/{market}/{code}")
async def quote(market: str, code: str, db: Session = Depends(get_db)) -> dict:
    """현재가 — DB 캐시 우선, 외부 호출은 짧은 타임아웃 + 백그라운드 갱신.

    1. DB Price 있고 60초 이내 → 즉시 반환 + 백그라운드 갱신 trigger
    2. DB Price 있고 오래됨    → 짧게 기다려보고 안 오면 DB 값 + 백그라운드 갱신
    3. DB Price 없음            → 외부 호출 (max_wait=2s)
    """
    from datetime import datetime, timedelta
    from ..services.quotes import _spawn_refresh

    mkt = market.upper()
    if mkt not in ("KRX", "NASDAQ", "NYSE", "AMEX", "UPBIT"):
        raise HTTPException(status_code=404, detail="unknown market")
    sym = (
        db.query(Symbol)
        .filter(Symbol.market == mkt, Symbol.code == code)
        .first()
    )

    # 시드 한글명 가져오기
    seed_name = _seed_name(mkt, code)

    # DB에 없으면 시드로 즉시 등록 (사용자가 매수 못 하는 일 방지)
    if not sym and seed_name:
        from ..services.sources.us_seeds import US_SEEDS
        from ..services.sources.kr_seeds import KR_SEEDS
        meta_us = next((x for x in US_SEEDS if x[0] == code), None)
        meta_kr = next((x for x in KR_SEEDS if x[0] == code), None)
        if meta_us:
            _, name, m, asset_type = meta_us
            sym = Symbol(code=code, name=name, market=m, asset_type=asset_type, currency="USD", is_active=True)
        elif meta_kr:
            _, name, asset_type, sector = meta_kr
            sym = Symbol(code=code, name=name, market="KRX", asset_type=asset_type, currency="KRW", sector=sector, is_active=True)
        if sym:
            db.add(sym)
            try:
                db.commit()
                db.refresh(sym)
            except Exception:
                db.rollback()
                sym = None

    db_price = db.get(Price, sym.id) if sym else None

    # 이름 자가복구
    if sym and seed_name and sym.name != seed_name:
        sym.name = seed_name
        try:
            db.commit()
        except Exception:
            db.rollback()
    display_name = (sym.name if sym else None) or seed_name or code

    # 이름 미해결(코드 그대로) → Toss 종목정보로 해결 + DB에 반영.
    # pykrx 전종목 목록에 없는 ETN/레버리지 등이 코드로만 뜨는 것을 보완.
    if display_name == code:
        try:
            info = (await _toss.fetch_stock_info([code])).get(code)
        except Exception:
            info = None
        if info and info.get("name"):
            display_name = info["name"]
            if sym:
                sym.name = display_name
            elif info.get("market") != mkt:
                # URL의 시장과 Toss가 알려 준 시장이 다르면 종목을 만들지 않는다
                # (예: /quote/KRX/AAPL → 달러 가격을 원화로 거래하는 KRX 종목이 생기던 문제).
                pass
            else:
                sym = Symbol(
                    code=code,
                    name=display_name,
                    market=mkt,
                    asset_type=info.get("asset_type", "STOCK"),
                    currency=info.get("currency")
                    or ("USD" if mkt in ("NASDAQ", "NYSE", "AMEX") else "KRW"),
                    is_active=True,
                )
                db.add(sym)
            try:
                db.commit()
                db.refresh(sym)
                db_price = db.get(Price, sym.id) if sym else db_price
            except Exception:
                db.rollback()

    # DB Price가 신선하면 즉시 반환 (UPBIT는 30s, 그 외는 60s)
    fresh_window = timedelta(seconds=30 if mkt == "UPBIT" else 60)
    db_fresh = (
        db_price is not None
        and db_price.ts is not None
        and (datetime.utcnow() - db_price.ts) < fresh_window
    )

    if db_fresh:
        _spawn_refresh(mkt, code)
        return {
            "market": mkt,
            "code": code,
            "name": display_name,
            "symbol_id": sym.id if sym else None,
            "currency": sym.currency if sym else ("USD" if mkt in ("NASDAQ", "NYSE", "AMEX") else "KRW"),
            "price": str(db_price.price),
            "prev_close": str(db_price.prev_close) if db_price.prev_close else None,
            "source": "db_fresh",
        }

    # DB가 오래됐거나 없음 → 외부 호출 (DB가 있으면 짧게, 없으면 좀 더 기다림)
    q = await get_quote(mkt, code, max_wait=1.5 if db_price else 3.0)

    if not q and not db_price:
        raise HTTPException(status_code=404, detail="quote unavailable")

    price = q["price"] if q else db_price.price
    prev = (q.get("prev_close") if q else None) or (db_price.prev_close if db_price else None)
    return {
        "market": mkt,
        "code": code,
        "name": display_name,
        "symbol_id": sym.id if sym else None,
        "currency": sym.currency if sym else ("USD" if mkt in ("NASDAQ", "NYSE", "AMEX") else "KRW"),
        "price": str(price),
        "prev_close": str(prev) if prev else None,
        "source": "ondemand" if q else "db_stale",
    }


@router.get("/status")
async def status() -> dict:
    """시장별 세션(정규장·애프터마켓·데이마켓·프리마켓) + 개장 여부 + 운영시간."""
    from datetime import datetime
    from ..services.market_calendar import (
        HOURS,
        KST,
        _sessions_today,
        market_session,
        refresh_sessions,
    )

    # 캐시가 오늘 것이 아니면 백그라운드로 갱신(응답은 블로킹하지 않음).
    # 워밍업/주기 루프가 이미 채워두므로 대개 캐시 히트.
    for _c in ("KR", "US"):
        if _sessions_today(_c) is None:
            asyncio.create_task(refresh_sessions(_c))

    out = {}
    for m in ("KRX", "NASDAQ", "NYSE", "AMEX", "UPBIT"):
        info: dict = {
            "open": is_market_open(m),
            "session": market_session(m),  # 데이마켓/프리마켓/정규장/애프터마켓/장마감/24시간
            "next_open": next_open(m).isoformat() if m != "UPBIT" else None,
        }
        if m == "UPBIT":
            info["hours_local"] = "24시간"
            info["hours_kst"] = "24시간"
        elif m in HOURS:
            open_t, close_t, tz = HOURS[m]
            info["hours_local"] = f"{open_t.strftime('%H:%M')}~{close_t.strftime('%H:%M')}"
            today_local = datetime.now(tz)
            o = today_local.replace(hour=open_t.hour, minute=open_t.minute, second=0, microsecond=0).astimezone(KST)
            c = today_local.replace(hour=close_t.hour, minute=close_t.minute, second=0, microsecond=0).astimezone(KST)
            if c.day != o.day or c < o:
                info["hours_kst"] = f"{o.strftime('%H:%M')}~익일 {c.strftime('%H:%M')}"
            else:
                info["hours_kst"] = f"{o.strftime('%H:%M')}~{c.strftime('%H:%M')}"
        out[m] = info
    return out


_ind_cache: tuple[float, list[dict]] | None = None
_IND_FRESH = 30.0
_ind_inflight = False


@router.get("/indicators")
async def indicators() -> list[dict]:
    """하단·홈 지표바용: 나스닥·S&P 500·달러 환율(yfinance) + 코스피·코스닥(Toss).
    실패 항목은 생략. 30초 캐시 (모든 화면이 15초마다 부르므로 외부 호출을 줄인다)."""
    global _ind_inflight
    c = _ind_cache
    if c and time.time() - c[0] < _IND_FRESH:
        return c[1]
    if c:  # 오래됨 → 지금 값을 바로 주고 뒤에서 갱신 (외부 호출 1~2초를 화면이 기다리지 않게)
        if not _ind_inflight:
            _ind_inflight = True
            asyncio.create_task(_ind_refresh())
        return c[1]
    return await _ind_refresh()


async def _ind_refresh() -> list[dict]:
    import asyncio as _asyncio

    from ..services.history import _yf_history
    from ..services.sources import yfinance_src as _yf

    global _ind_cache, _ind_inflight

    async def _yf_index(ticker: str, key: str, label: str, currency: str) -> dict | None:
        try:
            q = await _yf.fetch_quote(ticker)
            if not q:
                return None
            price = float(q["price"])
            prev = float(q.get("prev_close") or price)
            hist = await _yf_history("NASDAQ", ticker, "1mo", "1d")
            spark = [float(r["close"]) for r in hist][-30:]
            return {
                "key": key,
                "label": label,
                "price": price,
                "change_pct": ((price - prev) / prev * 100) if prev else 0.0,
                "spark": spark,
                "currency": currency,
            }
        except Exception:
            return None

    async def _toss_index(symbol: str, label: str) -> dict | None:
        try:
            candles = await _toss.fetch_index_candles(symbol, "1d", 30)
            prices = await _toss.fetch_index_prices([symbol])
            if prices.get(symbol):
                last = float(prices[symbol])
            elif candles:
                last = float(candles[-1]["close"])
            else:
                return None
            prev = float(candles[-2]["close"]) if len(candles) >= 2 else last
            spark = [float(r["close"]) for r in candles][-30:]
            return {
                "key": symbol,
                "label": label,
                "price": last,
                "change_pct": ((last - prev) / prev * 100) if prev else 0.0,
                "spark": spark,
                "currency": "KRW",
            }
        except Exception:
            return None

    results = await _asyncio.gather(
        _toss_index("KOSPI", "코스피"),
        _toss_index("KOSDAQ", "코스닥"),
        _yf_index("^IXIC", "NASDAQ", "나스닥", "USD"),
        _yf_index("^GSPC", "SP500", "S&P 500", "USD"),
        _yf_index("USDKRW=X", "USDKRW", "달러 환율", "KRW"),
    )
    out = [r for r in results if r]
    if out:
        _ind_cache = (time.time(), out)
    _ind_inflight = False
    return out or (_ind_cache[1] if _ind_cache else [])


# 호가/체결 stale-while-revalidate 캐시 — 첫 로딩만 외부 호출, 이후 폴링·재진입은 즉시.
_ob_cache: dict[str, tuple[float, dict]] = {}
_ob_inflight: set[str] = set()
_tr_cache: dict[str, tuple[float, list]] = {}
_tr_inflight: set[str] = set()
_OB_FRESH = 1.2
_TR_FRESH = 1.5


async def _ob_refresh(market: str, code: str) -> dict | None:
    try:
        if market.upper() == "UPBIT":
            ob = await _upbit.fetch_orderbook(code)
        else:
            ob = await _toss.fetch_orderbook(code)
    except Exception:
        ob = None
    if ob:
        _ob_cache[code] = (time.time(), ob)
    _ob_inflight.discard(code)
    return ob


@router.get("/orderbook/{market}/{code}")
async def orderbook(market: str, code: str) -> dict:
    """호가 (주식=Toss, 코인=Upbit) — stale-while-revalidate. 미지원/실패 시 빈 호가."""
    now = time.time()
    c = _ob_cache.get(code)
    if c and now - c[0] < _OB_FRESH:
        return c[1]
    if c:  # stale → 즉시 반환 + 백그라운드 갱신
        if code not in _ob_inflight:
            _ob_inflight.add(code)
            asyncio.create_task(_ob_refresh(market, code))
        return c[1]
    ob = await _ob_refresh(market, code)
    return ob or {"asks": [], "bids": [], "currency": None}


async def _tr_refresh(market: str, code: str, count: int) -> list | None:
    try:
        if market.upper() == "UPBIT":
            tr = await _upbit.fetch_trades(code, count)
        else:
            tr = await _toss.fetch_trades(code, count)
    except Exception:
        tr = None
    if tr:
        _tr_cache[code] = (time.time(), tr)
    _tr_inflight.discard(code)
    return tr


@router.get("/trades/{market}/{code}")
async def market_trades(market: str, code: str, count: int = 30) -> list[dict]:
    """최근 체결 (주식=Toss, 코인=Upbit) — stale-while-revalidate."""
    now = time.time()
    c = _tr_cache.get(code)
    if c and now - c[0] < _TR_FRESH:
        return c[1]
    if c:
        if code not in _tr_inflight:
            _tr_inflight.add(code)
            asyncio.create_task(_tr_refresh(market, code, count))
        return c[1]
    tr = await _tr_refresh(market, code, count)
    return tr or []


@router.get("/stream/coin")
async def coin_stream() -> StreamingResponse:
    """코인 실시간 시세 스트림 (SSE). Upbit 웹소켓 → 변경분 push."""
    from ..services import upbit_ws as _ws

    q = _ws.subscribe()

    async def gen():
        try:
            snap = _ws.all_latest()
            if snap:
                yield f"data: {json.dumps(snap)}\n\n"
            while True:
                batch = await q.get()
                yield f"data: {json.dumps(batch)}\n\n"
        finally:
            _ws.unsubscribe(q)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        # no-transform: 없으면 웹(Next)이 gzip으로 압축하면서 버퍼에 쌓아 두어 브라우저에 도착하지 않는다
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/history/{market}/{code}")
async def history(market: str, code: str, interval: str = "1d") -> list[dict]:
    if interval not in ("1d", "1h", "5m", "1m", "1w", "1mo", "all"):
        raise HTTPException(400, "interval must be 1m/5m/1h/1d/1w/1mo/all")
    return await get_history(market.upper(), code, interval)  # type: ignore


@router.get("/history/{market}/{code}/tail")
async def history_tail(market: str, code: str, interval: str = "1m") -> list[dict]:
    """마지막 봉 2개 — 차트 거래량·봉 실시간 갱신용 (지원 안 하는 시장/봉이면 [])."""
    if interval not in ("1d", "1h", "5m", "1m", "1w", "1mo", "all"):
        raise HTTPException(400, "interval must be 1m/5m/1h/1d/1w/1mo/all")
    return await get_tail(market.upper(), code, interval)  # type: ignore


@router.get("/popular")
async def popular(
    market: str = Query(..., pattern="^(KRX|US|UPBIT)$"),
    sort: str = Query(
        "value",
        pattern="^(value|volume|change|decline|market_cap|toss_value|toss_volume)$",
    ),
    limit: int = Query(30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[dict]:
    """시장별 인기종목.

    - market: KRX(국내) / US(해외) / UPBIT(코인)
    - sort:   value(거래대금) / volume(거래량) / change(급등) /
              decline(급락) / market_cap(시가총액)
    """
    rows = await popular_svc(market, sort, limit)  # type: ignore
    # 관심(하트) 토글용 symbol_id 보강
    if rows:
        codes = [r["code"] for r in rows]
        id_map = {
            (s.market, s.code): s.id
            for s in db.query(Symbol.id, Symbol.market, Symbol.code)
            .filter(Symbol.code.in_(codes))
            .all()
        }
        for r in rows:
            r["symbol_id"] = id_map.get((r["market"], r["code"]))
            r["industry"] = industry_label(r["market"], r["code"], r.get("name"))
        row_codes = [r["code"] for r in rows]
        # 시가총액 보강: rows에 비어 있으면 종목정보 캐시(발행주식수)로 즉시 채움
        # → 콜드 스타트에도 60초 캐시 사이클을 안 기다리고 바로 반영.
        if market != "UPBIT":
            # 이미 시가총액이 채워진 종목은 발행주식수 조회가 불필요 → 빠진 것만 조회.
            # (popular 서비스가 대개 채워주므로 웜 상태에선 외부 호출 자체를 건너뜀)
            missing = [r["code"] for r in rows if not r.get("market_cap")]
            info: dict = {}
            if missing:
                # 캐시 미스가 섞이면 외부 호출로 1~2초 지연됨(간헐적 느림). 짧게만 기다리고
                # 못 받으면 백그라운드로 데워 다음 폴링(2초)에 반영 → 응답은 안 막힘.
                try:
                    info = await asyncio.wait_for(
                        _toss.fetch_stock_info(missing), timeout=0.4
                    )
                except asyncio.TimeoutError:
                    info = {}
                    asyncio.create_task(_toss.fetch_stock_info(missing))
            usdkrw = 0.0
            if market == "US":
                try:
                    from ..services.fx import get_usdkrw

                    usdkrw = float(await get_usdkrw() or 0)
                except Exception:
                    usdkrw = 0.0
            for r in rows:
                if r.get("market_cap"):
                    continue
                fi = info.get(r["code"]) or {}
                shares = fi.get("shares_outstanding")
                price = r.get("price")
                if not (shares and price):
                    continue
                if market == "US":
                    if usdkrw:
                        r["market_cap"] = shares * price * usdkrw
                else:
                    r["market_cap"] = shares * price
        # 거래비율(호가 근사). 국내/해외=Toss, 코인=Upbit. 캐시 즉시반환 + 백그라운드 갱신.
        if market == "UPBIT":
            _spawn_upbit_ratio_refresh(row_codes)
        else:
            _spawn_ratio_refresh(row_codes)
        for r in rows:
            c = _ratio_cache.get(r["code"])
            r["buy_ratio"] = c[1] if c else None
    return rows


@router.get("/industries")
async def industries() -> list[dict]:
    """업종별/테마별 종목 — 한국/미국/코인 묶음."""
    return await industries_svc()


@router.get("/coin-logos")
async def coin_logos() -> dict[str, str]:
    """코인 고화질 로고 URL 맵 {"KRW-BTC": url}. 없는 코인은 프론트가 대체 로고 사용."""
    return coin_logos_svc()


@router.post("/symbols/sync")
async def manual_sync(_admin: User = Depends(admin_required)) -> dict:
    return await sync_all()


@router.get("/debug")
async def debug(_admin: User = Depends(admin_required), db: Session = Depends(get_db)) -> dict:
    """진단: 외부 소스 / DB 상태."""
    import asyncio as _asyncio

    out: dict = {}

    # Symbol DB
    out["symbol_count"] = {
        m: db.query(Symbol).filter(Symbol.market == m).count()
        for m in ("KRX", "NASDAQ", "NYSE", "UPBIT")
    }
    out["sample_krx"] = [
        {"code": s.code, "name": s.name}
        for s in db.query(Symbol).filter(Symbol.market == "KRX").limit(5).all()
    ]

    # pykrx 상태
    def _check_pykrx() -> dict:
        try:
            from ..services.sources.kis import _patch_requests_for_krx
            _patch_requests_for_krx()
            from datetime import datetime, timedelta

            from pykrx import stock  # type: ignore

            res: dict = {"installed": True}
            today = datetime.now()
            for d in range(0, 7):
                date = (today - timedelta(days=d)).strftime("%Y%m%d")
                try:
                    df = stock.get_market_ohlcv_by_ticker(date=date, market="ALL")
                    if df is not None and len(df) > 0:
                        res["sample_date"] = date
                        res["rows"] = len(df)
                        return res
                except Exception as e:
                    res.setdefault("errors", []).append(f"{date}: {e}")
            res["empty"] = True
            return res
        except Exception as e:
            return {"installed": False, "error": str(e)}

    out["pykrx"] = await _asyncio.wait_for(_asyncio.to_thread(_check_pykrx), timeout=30)

    # yfinance 상태
    def _check_yf() -> dict:
        try:
            import yfinance as yf  # type: ignore

            t = yf.Ticker("AAPL")
            fi = t.fast_info
            return {
                "installed": True,
                "AAPL_price": float(fi.last_price or 0),
                "AAPL_prev": float(fi.previous_close or 0),
            }
        except Exception as e:
            return {"installed": False, "error": str(e)}

    out["yfinance"] = await _asyncio.wait_for(_asyncio.to_thread(_check_yf), timeout=20)

    # KIS 상태
    from ..services.sources import kis as _kis

    out["kis"] = {
        "configured": _kis._configured(),
        "env": _kis.settings.KIS_ENV if _kis._configured() else None,
    }
    if _kis._configured():
        tok = await _kis.get_access_token()
        out["kis"]["token_ok"] = bool(tok)
        sample = await _kis.fetch_price("005930")
        out["kis"]["samsung_quote"] = {k: str(v) for k, v in sample.items()} if sample else None

    return out
