"""실시간 수집 — 날씨(초단기실황·단기예보)·특보·safetydata·긴급재난문자·하천·산사태(fetch_live.py에서 분리)."""
from __future__ import annotations

import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone


import live_common as lc
from live_common import *  # noqa: F401,F403
from live_common import (_DEAD, _DEAD_WHY, _TMO, _base, _hub_raw, _hub_text, _note_slow)  # noqa: F401

# --------------------------------------------------------------------------- 1. 초단기실황 / 단기예보
def ncst_base(dt: datetime):
    """초단기실황 published ~HH:10; use previous hour when minute < 40."""
    if dt.minute < 40:
        dt = dt - timedelta(hours=1)
    return dt.strftime("%Y%m%d"), dt.strftime("%H00")


def vilage_base(dt: datetime):
    """단기예보 issued 02,05,...,23 at ~HH:10."""
    d = dt - timedelta(minutes=10)
    hours = [2, 5, 8, 11, 14, 17, 20, 23]
    h = max([x for x in hours if x <= d.hour], default=None)
    if h is None:
        d = d - timedelta(days=1)
        h = 23
    return d.strftime("%Y%m%d"), f"{h:02d}00"


def kma_items(data):
    resp = data.get("response", {})
    code = str(resp.get("header", {}).get("resultCode"))
    if code not in ("00", "0"):
        if code == "03":  # NO_DATA
            return []
        raise HttpError("kma" + code)
    items = resp.get("body", {}).get("items", {})
    if not items:
        return []
    items = items.get("item", [])
    return items if isinstance(items, list) else [items]


def fetch_weather(sgg, prev):
    out = {"updated": now_kst().isoformat(timespec="seconds"), "status": "ok",
           "base_time": None, "by_sgg": {}}
    if not KEY_KMA:
        out["status"] = "no_key"
        return out
    old = (prev or {}).get("by_sgg", {}) or {}
    now = now_kst()
    bd, bt = ncst_base(now)
    out["base_time"] = f"{bd[:4]}-{bd[4:6]}-{bd[6:]}T{bt[:2]}:00+09:00"
    vd, vt = vilage_base(now)
    skip_vilage = os.environ.get("LIVE_SKIP_VILAGE") == "1"
    month = now.month
    errors: dict[str, int] = {}
    new = {}
    cache_ncst, cache_vil = {}, {}
    stop = False
    for row in sgg:
        code = str(row["code"])
        nx, ny = row.get("nx"), row.get("ny")
        if nx is None or ny is None:
            continue
        if stop:
            if code in old:
                new[code] = old[code]
            continue
        key = (nx, ny)
        rec = {"t": None, "feels": None, "feels_type": None, "rn1": None, "reh": None,
               "wsd": None, "pty": None, "tmx": None, "tmn": None, "pop": None}
        try:
            if key not in cache_ncst:
                data = get_json(f"{KMA_VILAGE}/getUltraSrtNcst",
                                {"pageNo": 1, "numOfRows": 10, "dataType": "JSON",
                                 "base_date": bd, "base_time": bt, "nx": nx, "ny": ny}, KEY_KMA)
                cache_ncst[key] = {it["category"]: fnum(it.get("obsrValue")) for it in kma_items(data)}
            obs = cache_ncst[key]
            rec["t"] = obs.get("T1H")
            rec["rn1"] = obs.get("RN1")
            rec["reh"] = obs.get("REH")
            rec["wsd"] = obs.get("WSD")
            rec["pty"] = int(obs["PTY"]) if obs.get("PTY") is not None else None
            rec["feels"], rec["feels_type"] = feels_like(rec["t"], rec["reh"], rec["wsd"], month)
        except HttpError as e:
            errors[e.code] = errors.get(e.code, 0) + 1
            if code in old:
                new[code] = old[code]  # keep stale record
            if e.code == "budget" or e.code == "kma22":  # budget / quota exceeded -> stop hammering
                stop = True
            continue
        if not skip_vilage and lc._calls < MAX_CALLS - 20:
            try:
                if key not in cache_vil:
                    data = get_json(f"{KMA_VILAGE}/getVilageFcst",
                                    {"pageNo": 1, "numOfRows": 1000, "dataType": "JSON",
                                     "base_date": vd, "base_time": vt, "nx": nx, "ny": ny}, KEY_KMA)
                    today = now.strftime("%Y%m%d")
                    hh = now.strftime("%H00")
                    v = {"tmx": None, "tmn": None, "pop": None, "fcst3h": []}
                    slots: dict[str, dict] = {}  # "YYYYMMDDHHMM" -> {ta,pty,pop,wsd,sky}
                    nowkey = now.strftime("%Y%m%d%H%M")
                    for it in kma_items(data):
                        d8, t4 = str(it.get("fcstDate", "")), str(it.get("fcstTime", ""))
                        c, val = it.get("category"), it.get("fcstValue")
                        if d8 == today:
                            if c == "TMX":
                                v["tmx"] = fnum(val)
                            elif c == "TMN":
                                v["tmn"] = fnum(val)
                            elif c == "POP" and v["pop"] is None and t4 >= hh:
                                v["pop"] = fnum(val)
                        if c in ("TMP", "PTY", "POP", "WSD", "SKY") and d8 + t4 > nowkey:
                            s = slots.setdefault(d8 + t4, {})
                            s["ta" if c == "TMP" else c.lower()] = fnum(val)
                    # 3시간 간격 8슬롯 = 24시간 타임라인
                    for k in sorted(slots)[:24][::3][:8]:
                        s = slots[k]
                        v["fcst3h"].append({"t": k[8:12], "d": k[6:8],
                                            "ta": s.get("ta"), "pty": iint(s.get("pty")),
                                            "pop": s.get("pop"), "wsd": s.get("wsd"),
                                            "sky": iint(s.get("sky"))})
                    cache_vil[key] = v
                rec.update(cache_vil[key])
            except HttpError as e:
                k = "vilage:" + e.code
                errors[k] = errors.get(k, 0) + 1
                if e.code in ("kma22", "budget"):
                    skip_vilage = True
        new[code] = rec
    out["by_sgg"] = new
    if errors:
        worst = max(errors, key=errors.get)
        fresh = sum(1 for r in new.values() if r.get("t") is not None)
        out["status"] = ("partial:" if fresh else "error:") + worst.split(":")[-1]
        out["errors"] = errors
    return out


# --------------------------------------------------------------------------- 2. 기상특보
WARN_TYPES = ["폭풍해일", "호우", "태풍", "강풍", "대설", "한파", "폭염", "건조", "풍랑", "해일", "황사"]
_WARN_RE = re.compile(r"(" + "|".join(WARN_TYPES) + r")\s*(중대경보|경보|주의보)\s*[:：]\s*([^\n\r]+)")


_SEA_RE = re.compile(r"바다|해상|먼바다|앞바다|평수구역")


def _sido_abbr(s):
    """경상북도→경북, 충청남도→충남, 전라북도→전북(그 외 앞 두 글자: 서울·부산·강원·전북특별자치도→전북 …)."""
    s = (s or "").strip()
    return s[0] + s[2] if s[:2] in ("경상", "충청", "전라") and len(s) > 2 else s[:2]


# 통보문은 시·군을 쪼개 부르기도 한다(여주동남부·구례산간·완도여서도). 이름이 시·군으로 시작하지 않는 섬·권역만 따로 적는다.
_AREA_ALIAS = {"울릉도.독도": ["울릉군"], "서해5도": ["옹진군"], "흑산도.홍도": ["신안군"], "거문도.초도": ["여수시"], "추자도": ["제주시"],
               "서울동남권": ["서초구", "강남구", "송파구", "강동구"], "서울동북권": ["도봉구", "노원구", "강북구", "성북구", "동대문구", "중랑구", "성동구", "광진구"],
               "서울서남권": ["강서구", "양천구", "구로구", "영등포구", "동작구", "관악구", "금천구"], "서울서북권": ["은평구", "종로구", "마포구", "서대문구", "중구", "용산구"]}
_GWANGJU_GU = {"동구", "서구", "남구", "북구", "광산구"}   # 2026-07 광주+전남 통합 뒤에도 통보문은 '광주'·'전라남도'를 따로 부른다


def split_areas(s):
    """괄호 밖의 쉼표로만 나눈다 — '전라남도(신안(흑산면제외), 진도)'처럼 괄호가 겹치는 통보문 대응."""
    out, depth, cur = [], 0, ""
    for ch in s or "":
        depth += (ch == "(") - (ch == ")")
        if ch == "," and depth <= 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    return [x.strip() for x in out + [cur] if x.strip()]


def _sido_rows(base, sgg):
    if not base:
        return []
    if base in ("광주", "전라남도", "전남"):
        return [r for r in sgg if _sido_abbr(r.get("sido_name")) == "전남" and (r["name"] in _GWANGJU_GU) == (base == "광주")]
    return [r for r in sgg if base in r.get("sido_name", "") or _sido_abbr(r.get("sido_name")) == _sido_abbr(base)]


def _city_rows(token, rows):
    """구역 이름 하나 → (그 이름으로 시작하는 시·군·구들, 시·군 전체를 부른 것인지). 여러 이름이 맞으면 가장 긴 이름."""
    token = re.sub(r"\(.*\)", "", token).strip()
    if token in _AREA_ALIAS:
        return [r for r in rows if r["name"] in _AREA_ALIAS[token]], token.startswith("서울")
    best, hit = "", []
    for r in rows:
        nm = r["name"]
        city = nm.split("시")[0] if re.search(r"시.+구$", nm) else nm[:-1] if len(nm) > 2 else nm   # 수원시장안구→수원
        if token.startswith(city):
            if len(city) > len(best):
                best, hit = city, []
            if city == best:
                hit.append(r)
    return hit, token in (best, best + "시", best + "군", best + "구")


def match_area_codes(area_text, sgg):
    """기상청 구역 하나('서울', '경기도(수원, 용인남부)', '대구(군위 제외)') → 시군구 코드.
    해상 구역은 육지에 매칭하지 않는다('남해동부먼바다'가 남해군에 걸리던 오탐). 시·군의 일부만 부르면 그 시·군 전체로 본다.
    '제외'는 나머지 전부이고, 일부만 제외된 시·군(구례산간 제외)은 남은 지역이 있으므로 계속 포함한다."""
    if _SEA_RE.search(re.sub(r"\(.*", "", area_text)):
        return []
    m = re.match(r"([^(]*)(?:\((.*)\))?\s*$", area_text.strip(), re.S)
    base, inner = (m.group(1).strip(), m.group(2)) if m else (area_text.strip(), None)
    rows = _sido_rows(base, sgg)
    if not rows:   # 시·도 없이 부른 섬·시군
        return sorted(str(r["code"]) for r in _city_rows(base, sgg)[0]) if base in _AREA_ALIAS else []
    if not inner:
        return sorted(str(r["code"]) for r in rows)
    tokens = split_areas(inner)
    if tokens and re.search(r"[^(]\s*제외$", tokens[-1]):
        tokens[-1] = re.sub(r"\s*제외$", "", tokens[-1])
        out = {str(r["code"]) for t in tokens for hit, whole in [_city_rows(t, rows)] if whole for r in hit}
        return sorted(str(r["code"]) for r in rows if str(r["code"]) not in out)
    codes = set()
    for t in tokens:
        hit, _ = _city_rows(t, rows)
        if t not in _AREA_ALIAS and (t.startswith(base) or not hit and _sido_abbr(t) == _sido_abbr(base)):   # '제주도산지'·'부산서부'처럼 시·도를 쪼갠 이름 — 어느 구인지 모르면 시·도 전체
            hit = rows
        if not hit:
            log(f"::warning::특보 구역을 시군구로 못 바꿈: {base}({t})")
        codes.update(str(r["code"]) for r in hit)
    return sorted(codes)


def parse_warn_text(text, sgg, since):
    items = []
    for m in _WARN_RE.finditer(text or ""):
        typ, level, body = m.group(1), m.group(2), m.group(3).strip()
        raw_areas = split_areas(body)
        codes = set()
        for a in raw_areas:
            codes.update(match_area_codes(a, sgg))
        items.append({"type": typ, "level": level, "areas": raw_areas,
                      "area_codes": sorted(codes), "since": since, "raw": m.group(0).strip()})
    return items


HUB_WRN_NOW = "https://apihub.kma.go.kr/api/typ01/url/wrn_now_data.php"
HUB_WRN_NOW_NEW = "https://apihub.kma.go.kr/api/typ01/url/wrn_now_data_new.php"
_WRN_CODE = {"W": "강풍", "R": "호우", "C": "한파", "D": "건조", "O": "해일", "N": "지진해일", "V": "풍랑",
             "T": "태풍", "S": "대설", "Y": "황사", "H": "폭염", "F": "안개"}
_LVL_CODE = {"1": "예비", "2": "주의보", "3": "경보", "4": "중대경보"}


def parse_hub_warn(txt, sgg):
    """API허브 특보현황 원문 → 통보문 파서(parse_warn_text)와 같은 항목 형식.
    열: REG_UP, REG_UP_KO, REG_ID, REG_KO, TM_FC, TM_EF, WRN, LVL, CMD, ED_TM — 한 줄이 특보구역 하나다.
    종류·수준이 같은 줄을 한 항목으로 묶고, 구역 이름은 통보문과 같은 이름이라 같은 해석기로 시군구 코드를 붙인다.
    예비특보는 prewarn이 맡고, 해제된 구역은 넣지 않는다."""
    groups, bad = {}, []
    for ln in (txt or "").splitlines():
        ln = ln.strip().rstrip("=").strip()
        if not ln or ln.startswith("#"):
            continue
        f = [x.strip() for x in (ln.split(",") if "," in ln else ln.split())]
        if len(f) < 9:
            continue
        up_ko, reg_ko, tm_fc, tm_ef, wrn, lvl, cmd = f[1], f[3], f[4], f[5], f[6], f[7], f[8]
        typ, level = _WRN_CODE.get(wrn, wrn), _LVL_CODE.get(lvl, lvl)
        if typ not in _WRN_CODE.values() or level not in _LVL_CODE.values():
            bad.append(ln[:80])
            continue
        if typ not in WARN_TYPES or level not in ("주의보", "경보", "중대경보") or "해제" in cmd or cmd in ("3", "4", "7"):
            continue
        area = f"{up_ko}({reg_ko})" if up_ko and up_ko != reg_ko else reg_ko
        g = groups.setdefault((typ, level), {"areas": [], "codes": set(), "tm": []})
        g["areas"].append(area)
        g["codes"].update(match_area_codes(area, sgg) or match_area_codes(reg_ko, sgg))
        g["tm"].append(re.sub(r"\D", "", tm_ef or tm_fc)[:12])
    if bad:   # 열이 밀리거나 값이 바뀌면 특보가 빠진 채 '특보 없음'이 된다 — 그보다 실패로 내 이전 값을 지킨다
        raise ValueError(f"알 수 없는 특보 행 {len(bad)}개: {bad[0]}")
    return [{"type": t, "level": lv, "areas": g["areas"], "area_codes": sorted(g["codes"]),
             "since": fmt_tm(min(g["tm"])), "raw": f"{t}{lv} : {', '.join(g['areas'])}"} for (t, lv), g in groups.items()]


def fetch_warnings_hub(sgg, prev, url=HUB_WRN_NOW, fe="f"):
    """기상특보 — 기상청 API허브 특보현황. 재난안전데이터공유플랫폼과 달리 IP 제한이 없어 GitHub Actions에서도 받아진다."""
    sec = {"updated": now_kst().isoformat(timespec="seconds"), "status": "ok", "items": [], "raw": None,
           "issued": None, "source": "기상청 API허브 특보현황"}
    if not KEY_HUB:
        return dict(sec, status="no_key")
    try:
        txt = _hub_raw(url, {"fe": fe, "tm": "", "disp": 1, "help": 1})
        sec["_text"] = txt   # 시험 기간에만: 원문 형식 확인용(파일에 쓰기 전에 지운다)
        if not re.search(r"REG_ID", txt):   # help=1 머리줄에 열 이름이 없으면 형식이 바뀐 것
            raise ValueError("열 이름 줄 없음")
        sec["items"] = parse_hub_warn(txt, sgg)
        sec["raw"] = "\n".join("o " + i["raw"] for i in sec["items"])[:4000]
        sec["issued"] = max((i["since"] for i in sec["items"] if i["since"]), default=None)
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    except ValueError as e:
        sec = dict(prev or {}, status="error:format", _text=sec.get("_text"), _why=str(e))
    return sec


def fmt_tm(s):
    s = str(s or "")
    if re.fullmatch(r"\d{12}", s):
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}T{s[8:10]}:{s[10:]}+09:00"
    return s or None


def fetch_warnings(sgg, prev):
    sec = {"status": "ok", "items": [], "raw": None, "issued": None}
    if not KEY_KMA:
        sec["status"] = "no_key"
        return sec
    try:
        # 특보현황조회 (stnId 108 = 전국/기상청본청). Items carry free-text blocks t1..t7/other.
        data = get_json(f"{KMA_WARN}/getPwnStatus",
                        {"pageNo": 1, "numOfRows": 10, "dataType": "JSON", "stnId": 108}, KEY_KMA)
        its = kma_items(data)
        if not its:
            return sec  # no active warnings
        it = its[0]
        since = fmt_tm(it.get("tmFc"))
        sec["issued"] = since
        text = "\n".join(str(it.get(k) or "") for k in ("t1", "t2", "t3", "t4", "t5", "t6", "t7", "other"))
        sec["raw"] = text[:4000]
        sec["items"] = parse_warn_text(text, sgg, since)
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    return sec


# --------------------------------------------------------------------------- safetydata 공통
def sd_rows(kind: str, want: int = 100, newest: bool = True) -> list[dict]:
    """플랫폼 목록 API에서 행을 가져온다. newest=True면 totalCount로 마지막 페이지를 계산해
    최신 행을 확보한다(기본 정렬이 오래된 순인 데이터셋 대비)."""
    ifcode, _ = SD_SETS[kind]
    key = SD_KEY.get(kind)
    if not key:
        raise HttpError("no_key")
    url = SD_API + ifcode
    base = {"serviceKey": key, "returnType": "json", "numOfRows": want}
    data = get_json(url, dict(base, pageNo=1))
    hdr = data.get("header", {})
    if str(hdr.get("resultCode", "00")) not in ("00", "0"):
        raise HttpError("sd" + str(hdr.get("resultCode")))
    rows = data.get("body") or []
    total = 0
    for k in ("totalCount", "totalCnt", "TotalCount"):
        try:
            total = int(data.get(k) or 0)
            if total:
                break
        except (TypeError, ValueError):
            pass
    if newest and total > want:
        last = (total + want - 1) // want
        data = get_json(url, dict(base, pageNo=last))
        rows = data.get("body") or []
        if len(rows) < want and last > 1:  # 마지막 페이지가 얇으면 앞 페이지 보충
            prev = get_json(url, dict(base, pageNo=last - 1))
            rows = (prev.get("body") or []) + rows
    return rows


def sd_active_warn_text(rows: list[dict]) -> tuple[str, str]:
    """특보통보문 행들 → (최신 발표시각, 현재 발효현황 텍스트)."""
    rows = sorted(rows, key=lambda r: str(r.get("PRSNTN_TM") or "").strip(), reverse=True)
    if not rows:
        return "", ""
    r0 = rows[0]
    return str(r0.get("PRSNTN_TM") or "").strip(), str(r0.get("SPNE_FRMNT_PRCON_CN") or "").strip()


def fetch_warnings_sd(sgg, prev):
    """기상특보 — 재난안전데이터공유플랫폼 특보통보문(DSSP-IF-00045).
    최신 통보문의 '특보발효현황내용'(o 특보명 : 지역 형식)을 기존 파서로 해석한다."""
    sec = {"updated": now_kst().isoformat(timespec="seconds"), "status": "ok", "items": [],
           "raw": None, "issued": None, "source": "기상청 특보통보문 · 재난안전데이터공유플랫폼"}
    try:
        tm, text = sd_active_warn_text(sd_rows("warn", 100))
        since = fmt_tm(tm[:12]) if tm else None
        sec["issued"] = since
        sec["raw"] = text[:4000]
        if text and text.replace("o", "").replace("없음", "").strip():
            sec["items"] = parse_warn_text(text, sgg, since)
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    return sec


def fetch_prewarn_sd(prev):
    """예비특보 — 최신 관측분의 예비특보 발효현황 텍스트(컬럼명 SPNE_FRMNT_PRCON_TM가 실제 내용)."""
    sec = {"updated": now_kst().isoformat(timespec="seconds"), "status": "ok",
           "at": None, "text": "", "none": True,
           "source": "기상청 예비특보 · 재난안전데이터공유플랫폼"}
    try:
        rows = sorted(sd_rows("prewarn", 50),
                      key=lambda r: str(r.get("OBSRVN_DT") or ""), reverse=True)
        if rows:
            r0 = rows[0]
            sec["at"] = fmt_tm(str(r0.get("OBSRVN_DT") or "")[:12])
            text = str(r0.get("SPNE_FRMNT_PRCON_TM") or "").strip()
            sec["text"] = text[:2000]
            sec["none"] = text.replace("o", "").replace("없음", "").strip() == ""
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    return sec


def _sd_dt(s):
    try:
        return datetime.strptime(str(s)[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=KST)
    except ValueError:
        return None


def fetch_landslide_sd(prev):
    """산사태 — 예보(공식 발령, DSSP-IF-00734) + 예측(1시간 분석, DSSP-IF-00735)."""
    sec = {"updated": now_kst().isoformat(timespec="seconds"), "status": "ok", "items": [],
           "source": "산림청 산사태 예보·예측 · 재난안전데이터공유플랫폼"}
    now = now_kst()
    errs = []
    ok_any = False
    try:  # 공식 예보: 지역별 마지막 상태가 '발령'이고 48시간 이내인 것
        rows = sd_rows("ls_fcst", 100)
        ok_any = True
        last_by_region: dict[str, dict] = {}
        for r in sorted(rows, key=lambda r: str(r.get("FRCST_APNT_DT") or "")):
            rg = str(r.get("OCRN_FRCST_APNT_INST_NM") or "").strip()
            if rg:
                last_by_region[rg] = r
        for rg, r in last_by_region.items():
            dt = _sd_dt(r.get("FRCST_APNT_DT"))
            if str(r.get("FRCST_APNT_STTS") or "").strip() != "발령":
                continue
            if not dt or (now - dt) > timedelta(hours=48):
                continue
            sec["items"].append({"kind": "fcst", "level": str(r.get("FRCST_APNT_KND_CD_NM") or ""),
                                 "region": rg, "at": dt.isoformat(timespec="seconds")})
    except HttpError as e:
        errs.append(e.code)
    try:  # 예측: 최신 분석 시각 배치(6시간 이내)만
        rows = sd_rows("ls_pred", 100)
        ok_any = True
        latest = max((str(r.get("PREDC_ANLS_DT") or "") for r in rows), default="")
        dt = _sd_dt(latest)
        if dt and (now - dt) <= timedelta(hours=6):
            for r in rows:
                if str(r.get("PREDC_ANLS_DT") or "") == latest:
                    sec["items"].append({"kind": "pred", "level": str(r.get("LNLD_FRCST_NM") or ""),
                                         "region": str(r.get("SGG_NM") or "").strip(),
                                         "at": dt.isoformat(timespec="seconds")})
    except HttpError as e:
        errs.append(e.code)
    if errs and not ok_any:
        sec = dict(prev or {}, status="error:" + errs[0])
    elif errs:
        sec["status"] = "partial:" + errs[0]
    return sec


# --------------------------------------------------------------------------- 3. 긴급재난문자
def fetch_messages(prev):
    sec = {"updated": now_kst().isoformat(timespec="seconds"), "status": "ok", "items": []}   # updated: 화면이 구역별 신선도를 이 값으로 본다
    if not KEY_SAFETY:
        sec["status"] = "no_key"
        return sec
    try:
        now = now_kst()
        since = now - timedelta(hours=24)
        items = []
        # crtDt = 조회시작일자 (YYYYMMDD); fetch from yesterday, filter last 24h locally.
        data = get_json(SAFETY_MSG, {"serviceKey": KEY_SAFETY, "returnType": "json",
                                     "pageNo": 1, "numOfRows": 400,
                                     "crtDt": since.strftime("%Y%m%d")})
        hdr = data.get("header", {})
        if str(hdr.get("resultCode", "00")) not in ("00", "0"):
            raise HttpError("sd" + str(hdr.get("resultCode")))
        for r in data.get("body") or []:
            t = str(r.get("CRT_DT") or "")
            ts = None
            for fmt in ("%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
                try:
                    ts = datetime.strptime(t[:19], fmt).replace(tzinfo=KST)
                    break
                except ValueError:
                    pass
            if ts and ts < since:
                continue
            items.append({"time": ts.isoformat(timespec="seconds") if ts else t,
                          "region": r.get("RCPTN_RGN_NM"), "text": r.get("MSG_CN"),
                          "type": r.get("DST_SE_NM"), "step": r.get("EMRG_STEP_NM"),
                          "id": r.get("SN")})
        seen, dedup = set(), []
        for it in sorted(items, key=lambda x: x["time"] or "", reverse=True):
            k = it.get("id") or (it["time"], it["text"])
            if k in seen:
                continue
            seen.add(k)
            dedup.append(it)
        sec["items"] = dedup[:200]
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    return sec


# --------------------------------------------------------------------------- 4. 하천 수위
def _rows(d):
    if isinstance(d, dict):
        for k in ("content", "list", "data", "items"):
            if k in d:
                return d[k] or []
    return d if isinstance(d, list) else []


def _g(r, *keys):
    for k in keys:
        for kk in (k, k.upper(), k.lower()):
            if kk in r and r[kk] not in ("", None):
                return r[kk]
    return None


def fetch_river(prev):
    sec = {"status": "ok", "items": []}
    if not KEY_HRFCO:
        sec["status"] = "no_key"
        return sec
    try:
        info = get_json(f"{HRFCO}/{KEY_HRFCO}/waterlevel/info.json")
        latest = get_json(f"{HRFCO}/{KEY_HRFCO}/waterlevel/list/10M.json")
        lv = {}
        for r in _rows(latest):
            c = str(_g(r, "wlobscd") or "")
            if c and (c not in lv or str(_g(r, "ymdhm")) > str(_g(lv[c], "ymdhm"))):
                lv[c] = r
        items = []
        for r in _rows(info):
            c = str(_g(r, "wlobscd") or "")
            if not c:
                continue
            d = lv.get(c, {})
            ymdhm = str(_g(d, "ymdhm") or "")
            t = (f"{ymdhm[:4]}-{ymdhm[4:6]}-{ymdhm[6:8]}T{ymdhm[8:10]}:{ymdhm[10:12]}+09:00"
                 if len(ymdhm) == 12 else None)
            attn, warn = fnum(_g(r, "attwl")), fnum(_g(r, "wrnwl"))
            level = fnum(_g(d, "wl"))
            if level is None or (attn is None and warn is None):
                continue  # keep only flood-relevant stations with a fresh reading
            items.append({"station": _g(r, "obsnm"), "code": c,
                          "lat": fnum(_g(r, "lat")), "lon": fnum(_g(r, "lon")),
                          "level_m": level, "attn": attn, "warn": warn,
                          "alarm": fnum(_g(r, "almwl")), "severe": fnum(_g(r, "srswl")),
                          "time": t, "agency": _g(r, "agcnm")})
        # stations closest to / above 주의 first; cap 300
        items.sort(key=lambda x: -(x["level_m"] / x["attn"]) if x["attn"] else 0)
        sec["total_stations"] = len(items)
        sec["items"] = items[:300]
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    return sec


# --------------------------------------------------------------------------- 5. 산사태
def fetch_landslide(sgg, prev):
    """산림청_산사태예측정보 (data.go.kr 15074800, needs its own 활용신청 on the same key).
    Endpoint verified on the portal page; response item field semantics are UNVERIFIED."""
    sec = {"status": "ok", "items": [], "source": "https://www.data.go.kr/data/15074800/openapi.do"}
    if not KEY_KMA:
        sec["status"] = "no_key"
        return sec
    try:
        data = get_json(KFS_LANDSLIDE, {"pageNo": 1, "numOfRows": 500, "_type": "json"}, KEY_KMA)
        resp = data.get("response", data)
        hdr = resp.get("header", {})
        if str(hdr.get("resultCode", "00")) not in ("00", "0"):
            raise HttpError("kfs" + str(hdr.get("resultCode")))
        its = resp.get("body", {}).get("items", {})
        its = its.get("item", its) if isinstance(its, dict) else its
        if isinstance(its, dict):
            its = [its]
        for r in its or []:
            name = str(r.get("sgg") or "")
            codes = [str(s["code"]) for s in sgg if s.get("name") and s["name"] in name]
            sec["items"].append({"level": r.get("lndslFrcstNm"), "area": name,
                                 "area_codes": codes, "time": r.get("prctnInfoAnlssDt")})
    except HttpError as e:
        sec = dict(prev or {}, status=f"error:{e.code}")
    return sec


