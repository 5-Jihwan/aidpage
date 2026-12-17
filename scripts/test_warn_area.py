"""기상특보 통보문의 구역 → 시군구 코드 해석 검사. 문장은 2026년 실제 통보문에서 가져왔다. 실행: python scripts/test_warn_area.py"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import live_alerts as L  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SGG = json.load(open(os.path.join(ROOT, "data", "admin", "sgg_index.json"), encoding="utf-8"))
NAME = {str(s["code"]): s["name"] for s in SGG}
got = lambda area: {NAME[c] for c in L.match_area_codes(area, SGG)}

# 일반구가 있는 시는 시 이름만 불러도 구 전부가 걸린다
assert got("경기도(수원, 용인남부, 안성)") == {"수원시장안구", "수원시권선구", "수원시팔달구", "수원시영통구", "용인시처인구", "용인시기흥구", "용인시수지구", "안성시"}
# '제외'는 나머지 전부. 시·군의 일부만 제외되면 그 시·군은 남는다
assert "군위군" not in got("대구(군위 제외)") and len(got("대구(군위 제외)")) == 8
assert got("서울(서울서북권 제외)").isdisjoint({"은평구", "마포구"}) and "강남구" in got("서울(서울서북권 제외)")
assert "제주시" in got("제주도(제주시북부 제외)")
# 겹친 괄호가 시·도 전체로 번지지 않는다
assert got("전라남도(담양, 신안(흑산면제외), 영광(낙월면 제외), 완도여서도)") == {"담양군", "신안군", "영광군", "완도군"}
# 비슷한 이름, 섬, 옛 시·도 이름, 바다
assert got("강원도(양양산지)") == {"양양군"}
assert got("제주도(제주도산지)") == {"제주시", "서귀포시"} and got("울릉도.독도") == {"울릉군"} and got("서해5도") == {"옹진군"}
assert got("광주") == {"동구", "서구", "남구", "북구", "광산구"} and "광산구" not in got("전라남도")
assert got("남해동부먼바다") == set() and got("제주도앞바다(제주도동부앞바다)") == set()
items = L.parse_warn_text("o 폭염중대경보 : 대구\r\no 강풍주의보 : 전라남도(구례산간, 신안(흑산면제외)), 부산", SGG, None)
assert [(i["type"], i["level"], len(i["areas"])) for i in items] == [("폭염", "중대경보", 1), ("강풍", "주의보", 2)]
print("warn area ok")
