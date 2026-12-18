"""집 PC 수집기: 등록 IP 밖이면 한 번만 묻고 멈추고, 안이면 네 섹션을 모두 받는지 검사(네트워크 없음). 실행: python scripts/test_sd_gate.py"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = ["fetch_sd_live.py"]   # --push 없음
import fetch_sd_live as S  # noqa: E402

os.environ["SAFETYDATA_KEY"] = "x"
for k in ("warn", "prewarn", "ls_fcst", "ls_pred"):
    S.SD_KEY[k] = "x"
calls, saved = [], []
S.maybe_welfare = lambda: None
S.hub_trial = lambda *a: None   # 시험 로그용 허브 호출 — 검사에서는 네트워크를 쓰지 않는다
S.push_notify = lambda out: None
S.flog = lambda m: None
S.save_json = lambda path, out, **k: saved.append(out)


def run(status):
    calls.clear()
    saved.clear()
    for name in ("fetch_warnings_sd", "fetch_prewarn_sd", "fetch_landslide_sd", "fetch_messages"):
        setattr(S, name, lambda *a, _n=name: calls.append(_n) or {"status": status, "items": []})
        getattr(S, name).__name__ = name
    S.main()


run("error:sd32")
assert calls == ["fetch_warnings_sd"] and not saved, (calls, "등록 IP 밖에서 더 묻거나 파일을 썼다")
run("ok")
assert len(calls) == 4 and saved and saved[0]["warnings"]["status"] == "ok", calls
run("error:timeout")
assert len(calls) == 4, "일시 오류까지 '집 밖'으로 보면 안 된다"
print("sd gate ok")
