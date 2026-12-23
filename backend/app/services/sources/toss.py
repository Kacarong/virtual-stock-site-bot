"""토스증권 Open API 시세 소스.

- 인증: POST /oauth2/token (OAuth2 Client Credentials Grant), access token 캐싱
- 현재가: GET /api/v1/prices?symbols=005930,AAPL  (배치, 최대 200)
- 캔들:  GET /api/v1/candles?symbol=&interval=1m|1d&count=
- 환율:  GET /api/v1/exchange-rate?baseCurrency=USD&quoteCurrency=KRW

심볼: KRX 6자리 코드(005930), US 티커(AAPL) — 앱의 code 필드와 동일하므로
      market 구분 없이 그대로 전달한다.

TOSS_CLIENT_ID / TOSS_CLIENT_SECRET 미설정 시 모든 호출은 graceful None/[] 반환.
전일종가(prev_close)는 /prices에 basePrice가 없어 직접 구해 캐싱한다: 국내 = 현재가 세션 직전 KRX 종가(KIS/yfinance 일봉),
미국 = 가격 세션(뉴욕 기준) 이전 마지막 Toss 일봉 종가.
"""
from __future__ import annotations

import asyncio
import fcntl
import json
import os
import re
import time
from datetime import datetime, timedelta
from pathlib import Path
from decimal import Decimal
from zoneinfo import ZoneInfo

import httpx
from loguru import logger

from ...config import settings

_KST = ZoneInfo("Asia/Seoul")
_ET = ZoneInfo("America/New_York")


def _base() -> str:
    return (settings.TOSS_API_BASE or "https://openapi.tossinvest.com").rstrip("/")


def _configured() -> bool:
    return bool(settings.TOSS_CLIENT_ID and settings.TOSS_CLIENT_SECRET)


def _unwrap(data):
    """Toss 응답은 {"result": ...} 래핑."""
    if isinstance(data, dict) and "result" in data:
        return data["result"]
    return data


# --- 토큰 캐시 -------------------------------------------------------
# Toss는 client당 토큰이 하나만 유효하다: 새로 발급하면 이전 토큰은 즉시 401.
# API·Worker가 각자 발급하면 늦게 뜬 쪽만 살고 다른 쪽은 최대 24시간 401 → 폴백(지연 시세)으로 떨어진다.
# 그래서 /data(두 컨테이너 공유)의 파일로 토큰을 공유하고, 401이면 파일을 다시 읽거나 새로 발급한다.

_token_cache: dict = {"token": None, "exp": 0.0}
_token_lock = asyncio.Lock()
_TOKEN_FILE = Path("/data/toss_token.json")


def _read_shared_token() -> tuple[str, float] | None:
    try:
        d = json.loads(_TOKEN_FILE.read_text())
        return d["token"], float(d["exp"])
    except Exception:
        return None


def _write_shared_token(token: str, exp: float) -> None:
    try:
        tmp = _TOKEN_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"token": token, "exp": exp}))
        os.chmod(tmp, 0o600)
        tmp.replace(_TOKEN_FILE)
    except Exception as e:
        logger.warning("Toss token share write failed: {}", e)


_LOCK_FILE = Path("/data/toss_token.lock")


def _issue_token_locked(rejected: str | None) -> tuple[str, float] | None:
    """프로세스 간 파일 잠금 안에서: 공유 토큰 재확인 → 유효하면 사용, 아니면 발급 후 저장.

    API·Worker가 동시에 발급해 서로의 토큰을 무효화하지 않도록 발급은 한 번에 한 프로세스만 한다.
    막히는 호출(flock, 동기 HTTP)이므로 asyncio.to_thread로 부른다.
    """
    with open(_LOCK_FILE, "a") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        try:
            now = time.time()
            shared = _read_shared_token()
            if shared and shared[0] != rejected and shared[1] > now + 60:
                return shared
            r = httpx.post(
                f"{_base()}/oauth2/token",
                data={
                    "grant_type": "client_credentials",
                    "client_id": settings.TOSS_CLIENT_ID,
                    "client_secret": settings.TOSS_CLIENT_SECRET,
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                timeout=10,
            )
            r.raise_for_status()
            data = r.json()
            tok = (data["access_token"], now + int(data.get("expires_in", 3600)))
            _write_shared_token(*tok)
            logger.info("Toss token issued (pid {})", os.getpid())
            return tok
        finally:
            fcntl.flock(lf, fcntl.LOCK_UN)


async def get_access_token(rejected: str | None = None) -> str | None:
    """유효 토큰. rejected=401을 받은 토큰이면 그 토큰은 다시 쓰지 않는다."""
    if not _configured():
        return None
    async with _token_lock:
        tok = _token_cache["token"]
        if tok and tok != rejected and _token_cache["exp"] > time.time() + 60:
            return tok
        try:
            got = await asyncio.to_thread(_issue_token_locked, rejected)
        except Exception as e:
            logger.warning("Toss token issue failed: {}", e)
            return None
        _token_cache["token"], _token_cache["exp"] = got
        return got[0]


async def _auth_headers(rejected: str | None = None) -> dict | None:
    t = await get_access_token(rejected)
    if not t:
        return None
    return {"Authorization": f"Bearer {t}"}


# --- 레이트리밋 보호 -------------------------------------------------
# Toss Open API는 429(Too Many Requests)를 반환한다. 모든 GET을 이 헬퍼로
# 통과시켜 동시성(semaphore)·최소 간격(spacing)·429 백오프 재시도를 강제한다.
_REQ_SEM = asyncio.Semaphore(4)  # 동시 요청 상한
_MIN_INTERVAL = 0.07  # 초 — 요청 사이 최소 간격
_last_ts = 0.0
_ts_lock = asyncio.Lock()


# 연결을 재사용한다: 요청마다 새로 연결하면 그때마다 DNS를 조회하는데, 조회가 가끔 4초 넘게 걸려
# 주문용 시세(5초 제한)를 못 받고 주문이 거절됐다.
_client = httpx.AsyncClient(timeout=10, limits=httpx.Limits(keepalive_expiry=120))


async def _space() -> None:
    global _last_ts
    async with _ts_lock:
        loop = asyncio.get_event_loop()
        wait = _MIN_INTERVAL - (loop.time() - _last_ts)
        if wait > 0:
            await asyncio.sleep(wait)
        _last_ts = loop.time()


async def _authed_get(path: str, params: dict, *, retries: int = 2):
    """인증 + 레이트리밋 + 429 백오프를 적용한 GET. 반환: _unwrap된 result 또는 None."""
    headers = await _auth_headers()
    if not headers:
        return None
    delay = 0.4
    for attempt in range(retries + 1):
        async with _REQ_SEM:
            await _space()
            try:
                r = await _client.get(f"{_base()}{path}", params=params, headers=headers)
            except httpx.RemoteProtocolError as e:
                # 재사용하려던 연결을 서버가 막 닫은 경우 → 새 연결로 다시
                if attempt < retries:
                    continue
                logger.debug("Toss GET {} error: {}", path, e)
                return None
            except Exception as e:
                logger.debug("Toss GET {} error: {}", path, e)
                return None
        if r.status_code == 401 and attempt < retries:
            # 다른 프로세스가 토큰을 새로 받아 우리 토큰이 무효가 됨 → 공유 토큰/재발급으로 1회 재시도
            headers = await _auth_headers(rejected=headers["Authorization"][7:])
            if not headers:
                return None
            continue
        if r.status_code == 429:
            if attempt < retries:
                await asyncio.sleep(delay)
                delay *= 2
                continue
            logger.debug("Toss 429 giving up: {}", path)
            return None
        if r.status_code >= 400:
            logger.debug("Toss GET {} status {}", path, r.status_code)
            return None
        try:
            return _unwrap(r.json())
        except Exception:
            return None
    return None


# --- 현재가 ---------------------------------------------------------

async def _fetch_price_rows(
    codes: list[str],
) -> dict[str, tuple[Decimal, Decimal | None, str | None]]:
    """/api/v1/prices 배치 호출. {code: (lastPrice, basePrice, timestamp)}.

    국내는 KRX+넥스트레이드 통합 가격(장 마감 뒤엔 넥스트레이드 가격). basePrice=기준가(전일 KRX 종가).
    timestamp = 마지막 체결 시각(ISO, +09:00)."""
    if not codes:
        return {}
    out: dict[str, tuple[Decimal, Decimal | None, str | None]] = {}
    for i in range(0, len(codes), 200):  # 최대 200개/콜
        chunk = codes[i : i + 200]
        rows = await _authed_get("/api/v1/prices", {"symbols": ",".join(chunk)}) or []
        for row in rows:
            sym = row.get("symbol")
            lp = row.get("lastPrice")
            if sym and lp is not None:
                try:
                    bp = row.get("basePrice")
                    out[sym] = (
                        Decimal(str(lp)),
                        Decimal(str(bp)) if bp not in (None, "", 0) else None,
                        row.get("timestamp"),
                    )
                except Exception:
                    pass
    return out


async def _fetch_last_prices(codes: list[str]) -> dict[str, Decimal]:
    """/api/v1/prices 배치 호출. {code: lastPrice}."""
    return {c: row[0] for c, row in (await _fetch_price_rows(codes)).items()}


# code → (조회한 KST 날짜, 현재가 세션 날짜, prev_close, 조회 시각).
# 오늘 세션이 이미 열렸으면 그날은 고정, 아직이면(장 시작 전·휴장일) 세션이 열릴 수 있으니 10분마다 다시 본다.
_prev_close_cache: dict[str, tuple[str, str, Decimal, float]] = {}
_PREV_CLOSE_RECHECK = 600.0


def _today_kst() -> str:
    return datetime.now(_KST).strftime("%Y-%m-%d")


async def _krx_closes(code: str) -> list[tuple[str, float]]:
    """KRX 단독 일봉 종가 [(YYYY-MM-DD, close)] 오름차순. KIS(설정돼 있으면) → yfinance."""
    from . import kis as _kis
    from . import yfinance_src as _yf

    # KIS 일봉 time은 날짜 문자열을 로컬 시각으로 바꾼 값이라 로컬로 되돌려 날짜를 읽는다
    rows = [(datetime.fromtimestamp(c["time"]).strftime("%Y-%m-%d"), c["close"])
            for c in await _kis.fetch_daily_candles(code, count=10)]
    return rows or await _yf.fetch_krx_daily_closes(code)


async def _prev_close(code: str) -> Decimal | None:
    """현재가 세션 직전 세션의 KRX 종가(= 기준가). /prices에는 basePrice가 없어(2026-11-29 확인) 이걸 쓴다.

    현재가 세션 = Toss 최신 일봉 날짜(주말·장 시작 전이면 직전 거래일). KRX 종가는 KIS/yfinance 일봉(KRX 단독)에서.
    못 구하면 None(캐시하지 않음 → 다음 조회 때 다시). Toss 일봉 종가는 통합 종가라 기준가로 쓰지 않는다."""
    day = _today_kst()
    hit = _prev_close_cache.get(code)
    if hit and hit[0] == day and (hit[1] == day or time.time() - hit[3] < _PREV_CLOSE_RECHECK):
        return hit[2]
    candles = await fetch_candles(code, interval="1d", count=2)
    if not candles:
        return hit[2] if hit and hit[0] == day else None
    session = datetime.fromtimestamp(candles[-1]["time"], _KST).strftime("%Y-%m-%d")
    if hit and hit[1] == session:
        pc = hit[2]  # 세션이 그대로면 기준가도 그대로 — KRX 일봉을 다시 받지 않는다
    else:
        krx = [c for d, c in await _krx_closes(code) if d < session]
        if not krx:
            return None
        pc = Decimal(str(krx[-1]))
    _prev_close_cache[code] = (day, session, pc, time.time())
    return pc


def _is_krx_code(code: str) -> bool:
    """국내 종목코드(005930, 0197X0 …)인지. 미국 티커는 영문으로 시작한다."""
    return bool(re.fullmatch(r"\d[0-9A-Z]{5}", code))


# code → (가격의 미국 세션 날짜, 전일 종가)
_us_prev_close_cache: dict[str, tuple[str, Decimal]] = {}


def _us_session(ts: str | None) -> str:
    """미국 가격의 세션 날짜(뉴욕 기준). 데이마켓(뉴욕 20:00~익일 04:00)은 다음 날 세션이라
    4시간을 더해 날짜를 읽는다 — 프리마켓 04:00·애프터마켓 ~20:00은 그날 그대로."""
    try:
        dt = datetime.fromisoformat(ts) if ts else datetime.now(_ET)
    except ValueError:
        dt = datetime.now(_ET)
    return (dt.astimezone(_ET) + timedelta(hours=4)).strftime("%Y-%m-%d")


async def _prev_close_us(code: str, ts: str | None) -> Decimal | None:
    """미국 종목 전일 종가 = 가격 세션 이전 마지막 정규장 일봉 종가.
    Toss 미국 일봉 time은 그 세션 날짜의 뉴욕 자정이다. 못 구하면 None(캐시 안 함)."""
    session = _us_session(ts)
    hit = _us_prev_close_cache.get(code)
    if hit and hit[0] == session:
        return hit[1]
    candles = await fetch_candles(code, interval="1d", count=5)
    prev = [
        c for c in candles or []
        if datetime.fromtimestamp(c["time"], _ET).strftime("%Y-%m-%d") < session
    ]
    if not prev:
        return None
    pc = Decimal(str(prev[-1]["close"]))
    _us_prev_close_cache[code] = (session, pc)
    return pc


async def fetch_prices(codes: list[str]) -> dict[str, dict]:
    """다수 종목 현재가. 반환 key=code, value={price, prev_close}."""
    if not _configured() or not codes:
        return {}
    last = await _fetch_price_rows(codes)
    if not last:
        return {}
    sem = asyncio.Semaphore(8)

    async def _pc(code: str) -> tuple[str, Decimal | None]:
        async with sem:
            if _is_krx_code(code):
                return code, await _prev_close(code)
            return code, await _prev_close_us(code, last[code][2])

    # 전일종가 = 기준가(basePrice). 응답에 없을 때만 일봉에서 구한다
    # (국내는 KRX 단독 종가, 미국은 직전 세션 일봉 종가).
    pcs = {c: row[1] for c, row in last.items() if row[1] is not None}
    pcs.update(await asyncio.gather(*(_pc(c) for c in last if c not in pcs)))
    out: dict[str, dict] = {}
    for code, (price, _b, _ts) in last.items():
        prev = pcs.get(code)
        out[code] = {"price": price, "prev_close": prev if prev is not None else price}
    return out


async def fetch_price(code: str) -> dict | None:
    """단일 종목 현재가. code='005930' 또는 'AAPL'."""
    m = await fetch_prices([code])
    return m.get(code)


# --- 캔들 -----------------------------------------------------------

def _parse_candles(res) -> list[dict]:
    """캔들 응답 → [{time(epoch s), open, high, low, close, volume}] 오름차순."""
    rows = res.get("candles", []) if isinstance(res, dict) else []
    out: list[dict] = []
    for row in rows:
        ts_iso = row.get("timestamp")
        if not ts_iso:
            continue
        try:
            t = int(datetime.fromisoformat(ts_iso.replace("Z", "+00:00")).timestamp())
            out.append(
                {
                    "time": t,
                    "open": float(row["openPrice"]),
                    "high": float(row["highPrice"]),
                    "low": float(row["lowPrice"]),
                    "close": float(row["closePrice"]),
                    "volume": float(row.get("volume") or 0),
                }
            )
        except Exception:
            continue
    out.sort(key=lambda x: x["time"])
    return out


async def fetch_candles(
    code: str,
    interval: str = "1d",
    count: int = 100,
    before: int | None = None,
    *,
    strict: bool = False,
) -> list[dict] | None:
    """캔들 차트. interval='1m'|'1d', 최대 200개.

    before: 이 시각(이 함수가 돌려주는 time 기준, epoch s) 이하의 봉만 — 과거로 페이지를 넘길 때
    이전 결과의 가장 오래된 time을 넘기면 그 바로 앞 봉부터 이어진다.
    strict: 조회 실패(통신 오류·4xx 등)면 None — 정상 응답의 빈 목록(더 과거 데이터 없음)과 구분할 때.
    반환: [{time(epoch s), open, high, low, close, volume}] 시간 오름차순.
    """
    if not _configured():
        return None if strict else []
    count = max(1, min(count, 200))
    params = {"symbol": code, "interval": interval, "count": count, "adjusted": "true"}
    if before is not None:
        # Toss before는 원래 timestamp(분봉=봉 끝 시각) 기준 '이하'. 아래에서 분봉을 1분 당기므로
        # 넘겨받은 time(봉 시작)이 곧 바로 앞 봉의 끝 시각이 된다.
        params["before"] = datetime.fromtimestamp(before, _KST).isoformat()
    res = await _authed_get("/api/v1/candles", params)
    if res is None and strict:
        return None
    rows = _parse_candles(res or {})
    if interval == "1m":
        # Toss 분봉 timestamp는 봉 '끝' 시각(14:27~14:28 봉 = 14:28). yfinance·Upbit·차트는
        # 봉 '시작' 시각을 쓰므로 1분 당겨 맞춘다 (안 맞추면 합칠 때 1분씩 어긋남).
        for r in rows:
            r["time"] -= 60
    return rows


# --- 시장 지표 (지수: 코스피/코스닥 등) -----------------------------

async def fetch_index_prices(symbols: list[str]) -> dict[str, Decimal]:
    """시장 지표 현재가. GET /api/v1/market-indicators/prices. {symbol: lastPrice}."""
    if not _configured() or not symbols:
        return {}
    out: dict[str, Decimal] = {}
    rows = await _authed_get(
        "/api/v1/market-indicators/prices", {"symbols": ",".join(symbols)}
    ) or []
    for row in rows:
        s = row.get("symbol")
        lp = row.get("lastPrice")
        if s and lp is not None:
            try:
                out[s] = Decimal(str(lp))
            except Exception:
                pass
    return out


async def fetch_index_candles(
    symbol: str, interval: str = "1d", count: int = 30
) -> list[dict]:
    """시장 지표 캔들. GET /api/v1/market-indicators/{symbol}/candles."""
    if not _configured():
        return []
    count = max(1, min(count, 200))
    res = await _authed_get(
        f"/api/v1/market-indicators/{symbol}/candles",
        {"interval": interval, "count": count},
    )
    return _parse_candles(res or {})


# --- 랭킹 (인기종목) ------------------------------------------------

# 앱 sort → Toss 랭킹 type. market_cap 은 Toss 미지원(→ 폴백 경로에서 처리).
_RANKING_TYPE = {
    "value": "MARKET_TRADING_AMOUNT",
    "volume": "MARKET_TRADING_VOLUME",
    "change": "TOP_GAINERS",
    "decline": "TOP_LOSERS",
    "toss_value": "TOSS_SECURITIES_TRADING_AMOUNT",
    "toss_volume": "TOSS_SECURITIES_TRADING_VOLUME",
}


def _f(v, default: float = 0.0) -> float:
    try:
        return float(v)
    except Exception:
        return default


async def fetch_rankings(
    market_country: str, sort: str, count: int = 30
) -> list[dict]:
    """랭킹(인기종목). market_country='KR'|'US'.

    반환: [{code, price, prev_close, change_pct(%), volume, value}] (순위 순).
    market_cap 정렬은 Toss 미지원 → [] 반환하여 호출측 폴백을 타게 한다.
    """
    if not _configured():
        return []
    tp = _RANKING_TYPE.get(sort)
    if not tp:
        return []
    count = max(1, min(count, 100))
    # 장중엔 realtime(토스 "실시간" 탭과 동일), 마감 후엔 빈 값이라 1d로 폴백.
    rows: list = []
    for dur in ("realtime", "1d"):
        res = await _authed_get(
            "/api/v1/rankings",
            {
                "type": tp,
                "marketCountry": market_country,
                "duration": dur,
                "count": count,
            },
        )
        if isinstance(res, dict):
            rows = res.get("rankings") or []
        if rows:
            break
    out: list[dict] = []
    for row in rows:
        code = row.get("symbol")
        price = row.get("price") or {}
        if not code or price.get("lastPrice") is None:
            continue
        cr = price.get("changeRate")
        change_pct = _f(cr) * 100 if cr not in (None, "") else 0.0
        out.append(
            {
                "code": code,
                "price": _f(price.get("lastPrice")),
                "prev_close": _f(price.get("basePrice")),
                "change_pct": change_pct,
                "volume": _f(row.get("tradingVolume")),
                "value": _f(row.get("tradingAmount")),
            }
        )
    return out


# --- 종목 정보 (이름/시장 조회) -------------------------------------

# Toss market 세그먼트 → 앱 market
_MARKET_MAP = {
    "KOSPI": "KRX",
    "KOSDAQ": "KRX",
    "KR_ETC": "KRX",
    "NYSE": "NYSE",
    "NASDAQ": "NASDAQ",
    "AMEX": "AMEX",
    "US_ETC": "NASDAQ",
}


def _asset_type(security_type: str | None) -> str:
    s = (security_type or "").upper()
    if "ETF" in s:
        return "ETF"
    if s == "ETN":
        return "ETN"
    return "STOCK"


# 종목정보 캐시 (이름·발행주식수·유형은 잘 안 바뀜 → 길게 캐시).
_stock_info_cache: dict[str, tuple[float, dict]] = {}
_STOCK_INFO_TTL = 3600.0  # 1시간


async def fetch_stock_info(codes: list[str]) -> dict[str, dict]:
    """종목 기본정보(이름/시장/통화/발행주식수). GET /api/v1/stocks?symbols= (최대 200).

    심볼별로 캐시(1h) — 탭 전환마다 재조회하지 않아 빠르고 429에 덜 취약.
    """
    if not _configured() or not codes:
        return {}
    now = time.time()
    out: dict[str, dict] = {}
    missing: list[str] = []
    for c in codes:
        e = _stock_info_cache.get(c)
        if e and now - e[0] < _STOCK_INFO_TTL:
            out[c] = e[1]
        else:
            missing.append(c)
    for i in range(0, len(missing), 200):
        chunk = missing[i : i + 200]
        rows = await _authed_get("/api/v1/stocks", {"symbols": ",".join(chunk)}) or []
        for row in rows:
            code = row.get("symbol")
            name = row.get("name") or row.get("englishName")
            if not code or not name:
                continue
            shares = row.get("sharesOutstanding")
            try:
                shares_f = float(shares) if shares not in (None, "") else None
            except Exception:
                shares_f = None
            info = {
                "name": name,
                "english_name": row.get("englishName"),
                "market": _MARKET_MAP.get(row.get("market") or "", "KRX"),
                "currency": row.get("currency") or "KRW",
                "asset_type": _asset_type(row.get("securityType")),
                "status": row.get("status"),
                "shares_outstanding": shares_f,
            }
            _stock_info_cache[code] = (now, info)
            out[code] = info
    return out


# --- 호가 / 체결 ----------------------------------------------------

async def fetch_orderbook(code: str) -> dict | None:
    """호가. GET /api/v1/orderbook?symbol=. 반환 {asks:[{price,volume}], bids:[...], currency}."""
    if not _configured():
        return None
    res = await _authed_get("/api/v1/orderbook", {"symbol": code})
    if not res:
        return None

    def _rows(key: str) -> list[dict]:
        return [
            {"price": _f(x.get("price")), "volume": _f(x.get("volume"))}
            for x in (res.get(key) or [])
        ]

    return {
        "asks": _rows("asks"),
        "bids": _rows("bids"),
        "currency": res.get("currency"),
    }


async def fetch_trades(code: str, count: int = 30) -> list[dict]:
    """최근 체결. GET /api/v1/trades?symbol=&count=. [{price, volume, timestamp}]."""
    if not _configured():
        return []
    res = await _authed_get(
        "/api/v1/trades", {"symbol": code, "count": max(1, min(count, 100))}
    )
    if not res:
        return []
    out: list[dict] = []
    for t in res:
        out.append(
            {
                "price": _f(t.get("price")),
                "volume": _f(t.get("volume")),
                "timestamp": t.get("timestamp"),
            }
        )
    return out


# --- 장 운영 세션 ---------------------------------------------------

_US_ET = ZoneInfo("America/New_York")


def _parse_dt(s: str | None, default_tz: ZoneInfo) -> datetime | None:
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=default_tz)
    return dt


async def fetch_market_sessions(
    country: str,
) -> list[tuple[str, datetime, datetime]]:
    """장 운영 세션. country='KR'|'US'.

    반환: [(session_key, 시작, 종료)] (tz-aware). 미국 정규장은 KST 자정을 넘겨
    이어지므로 previousBusinessDay·today·nextBusinessDay 세션을 모두 포함한다.
    """
    if not _configured():
        return []
    res = await _authed_get(f"/api/v1/market-calendar/{country}", {})
    if not res:
        return []
    tz = _KST if country == "KR" else _US_ET
    out: list[tuple[str, datetime, datetime]] = []
    for day_key in ("previousBusinessDay", "today", "nextBusinessDay"):
        day = res.get(day_key)
        if not day:
            continue
        node = day.get("integrated") if country == "KR" else day
        if not node:
            continue
        for key in ("dayMarket", "preMarket", "regularMarket", "afterMarket"):
            sess = node.get(key)
            if not sess:
                continue
            st = _parse_dt(sess.get("startTime"), tz)
            et = _parse_dt(sess.get("endTime"), tz)
            if st and et:
                out.append((key, st, et))
    return out


# --- 환율 -----------------------------------------------------------

async def fetch_usdkrw() -> Decimal | None:
    """USD→KRW 환율."""
    if not _configured():
        return None
    res = await _authed_get(
        "/api/v1/exchange-rate",
        {"baseCurrency": "USD", "quoteCurrency": "KRW"},
    )
    if not res:
        return None
    rate = res.get("rate") or res.get("midRate")
    return Decimal(str(rate)) if rate else None
