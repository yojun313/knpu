"""챗봇 도구 — 모델은 아래 도구를 JSON 한 줄로 요청하고, 서버가 실행해 결과를 돌려준다.

도구 결과에는 건수 · 줄 범위처럼 셀 수 있는 값을 코드가 미리 계산해 싣는다(모델이 목록을 세지 않게).
"""

import json
from pathlib import Path

from . import registry
from .config import REPO_ROOT

# 서비스 안내: 코드 위치 · 설명서 · 주소. 모델이 어디부터 볼지 정하는 지도 역할.
SERVICES = [
    {
        "key": "homepage",
        "name": "연구실 홈페이지 (FPEI)",
        "code": "homepage/server",
        "does": "연구원 소개·구성원·논문·소식·갤러리·입학 안내, 통합 로그인(회원가입·이메일 인증·패스키)과 관리자 편집 화면",
    },
    {
        "key": "manager",
        "name": "MANAGER",
        "code": "manager/server",
        "manuals": [
            "manager/server/app/public/manager.html",
            "manager/server/app/public/manuals/",
        ],
        "does": "연구 리소스 관리·빅데이터 분석 데스크톱 앱의 서버·다운로드·문서 페이지, LLM 프록시(/llm)",
    },
    {
        "key": "progress",
        "name": "MANAGER Web (진행 상황)",
        "code": "manager/web",
        "does": "MANAGER 작업 진행 상황 웹",
    },
    {
        "key": "crawler",
        "name": "CRAWLER",
        "code": "crawler",
        "does": "네이버 뉴스·카페, 유튜브 등 수집 작업 생성·큐·데이터베이스 관리",
    },
    {
        "key": "network",
        "name": "NETWORK",
        "code": "network",
        "manuals": ["network/app/static/manual.html"],
        "does": "텍스트 속 단어·행위자 네트워크 분석과 시각화(vis-network), 커뮤니티 탐지, AI 해석",
    },
    {
        "key": "statistics",
        "name": "STATISTICS",
        "code": "statistics",
        "manuals": ["statistics/app/static/manual.html"],
        "does": "크롤링 데이터 통계 분석(기술통계·상관·회귀·t검정/ANOVA·교차분석·군집·PCA 등), 표·차트, AI 통계 분석 사이드바",
    },
    {
        "key": "kemkim",
        "name": "KEMKIM",
        "code": "kemkim",
        "manuals": ["kemkim/app/static/manual.html"],
        "does": "KEM(DoV)·KIM(DoD) 미래신호 분석: 강한/약한/잠재/알려진 신호 사분면, 신호 추적, 단어별·그룹 AI 해석",
    },
    {
        "key": "mcdm",
        "name": "POLYDECISION",
        "code": "mcdm",
        "does": "AHP 다기준 의사결정: 계층 설계·설문 배포·응답 수집·일관성 검사·가중치 분석",
    },
    {
        "key": "whisper",
        "name": "WHISPER",
        "code": "whisper",
        "does": "음성·영상 파일 STT 노트: GPU 서버 전사, 진행률, 구간 재생·검색·내보내기",
    },
    {
        "key": "campus",
        "name": "CAMPUS",
        "code": "campus",
        "does": "경찰대학 캠퍼스를 3D로 걸어 다니는 구성원용 공간: 아바타 이동, 접속자 위치 공유, 채팅, 지도",
    },
    {
        "key": "dashboard",
        "name": "관리자 대시보드",
        "code": "admin",
        "does": "PM2 프로세스·서버 자원·로그·사용자·Git·ecosystem·nginx·포트 관리 (관리자 전용)",
    },
    {
        "key": "complaint",
        "name": "AI 고소장 생성 서비스",
        "code": "complaint/server",
        "does": "AI 상담으로 고소 사실을 정리하고 법령·판례(RAG)를 근거로 고소장 초안(docx/pdf) 생성",
    },
    {
        "key": "system",
        "name": "공통 모듈 (system)",
        "code": "system",
        "does": "로그인/세션(auth), DB 연결(db), LLM 클라이언트와 사용자별 LLM 설정(llm), 공용 UI·테마(ui, shared_ui.py), 서비스 주소(endpoints·services.json), 챗봇(chatbot)",
    },
]


# 서비스별 입력 → 출력 · 쓰임새: "이런 결과를 얻으려면 어떤 순서로 무엇을 쓰나" 같은 절차 질문의 지도
FLOWS = {
    "crawler": {
        "input": "플랫폼(네이버 뉴스·블로그·카페, 유튜브, China Daily, Sina) · 키워드 · 기간(YYYYMMDD) · 수집 옵션",
        "output": "크롤링 DB(기사·댓글 원본 CSV와 토큰화 CSV). STATISTICS·NETWORK·KEMKIM 에서 '크롤링 DB에서 선택'으로 바로 불러 쓴다",
        "use_for": "분석할 텍스트 데이터 모으기(대부분 분석의 첫 단계)",
    },
    "statistics": {
        "input": "크롤링 원본 CSV(기사·댓글·통계) 업로드 또는 크롤링 DB에서 선택, 또는 결과 zip",
        "output": "기술통계·상관·회귀·집단 비교·교차분석·군집·PCA 표와 차트, AI 통계 리포트, 결과 zip",
        "use_for": "반응(댓글·공감) 규모, 집단 차이, 변수 관계를 수치로 확인",
    },
    "kemkim": {
        "input": "토큰화 CSV(크롤링 DB의 토큰화 파일) 또는 결과 zip. 단어별 AI 해석에는 토큰화 전 원본 CSV를 추가로 연결",
        "output": "KEM(DoV)·KIM(DoD) 사분면의 강한/약한/잠재/알려진 신호어, 기간별 추적, 단어·신호군 AI 해석",
        "use_for": "떠오르는 이슈 · 미래신호(약한 신호) 찾기",
    },
    "network": {
        "input": "토큰화 CSV 업로드 또는 크롤링 DB에서 선택, 또는 nodes/edges 결과 zip. AI 해석용 원본 CSV 연결 가능",
        "output": "단어 동시출현 네트워크 그래프, 중심성, 커뮤니티(주제 묶음), AI 해석",
        "use_for": "어떤 단어·주제가 함께 묶여 논의되는지 구조 보기",
    },
    "mcdm": {
        "input": "평가 목표 · 기준 · 대안(계층 구조), 설문 응답자",
        "output": "쌍대비교 설문 링크, 응답 수집, 일관성 비율(CR), 기준·대안 가중치와 순위",
        "use_for": "정책 대안의 우선순위를 전문가 판단으로 정하기(AHP)",
    },
    "whisper": {
        "input": "음성 · 영상 파일(mp3·wav·m4a·mp4 등, 파일당 최대 2GB)",
        "output": "구간별 텍스트 전사, 검색 · 재생, 내보내기",
        "use_for": "인터뷰 · 회의 녹음을 텍스트로 바꿔 분석 자료로 쓰기",
    },
    "manager": {
        "input": "MANAGER 데스크톱 앱 설치(다운로드 페이지)",
        "output": "DB 관리 · 고급 분석(혐오 표현 분석, YOLO 등) 데스크톱 기능",
        "use_for": "웹 서비스에 없는 분석과 리소스 관리",
    },
    "campus": {
        "input": "구성원 계정 로그인(campus.knpu.re.kr). 설치 없이 브라우저에서 바로 실행",
        "output": "경찰대학 캠퍼스를 3D로 걷거나 차로 이동, 다른 접속자 위치·채팅 공유, 건물 이름·지도",
        "use_for": "캠퍼스 둘러보기, 건물 위치 확인, 접속한 구성원과 만나 대화하기",
    },
    "complaint": {
        "input": "피해 상황 대화(AI 상담) 또는 양식 입력",
        "output": "고소장 초안 docx / pdf",
        "use_for": "고소장 초안 작성",
    },
}


# 서비스별 기본 사용 절차 — 화면의 실제 문구로 쓴 확인된 단계(모델이 절차 질문에서 조합해 쓴다).
# 화면이 바뀌면 여기를 함께 고친다.
HOW_TO = {
    "crawler": [
        "crawler.knpu.re.kr 접속(로그인) → 'CRAWLER Control' 패널",
        "'크롤러'(수집 대상: 네이버 뉴스·블로그·카페, 유튜브 등)와 '옵션'(예: 기사+댓글) 선택",
        "'키워드' 입력(예: 반도체 산업), '시작일'·'종료일'을 YYYYMMDD 로 입력, 필요하면 '우선순위'·'속도(1~10)' 조정",
        "'작업 추가' → 'Running Jobs'/'Queued Jobs'에서 진행 확인",
        "끝나면 'Database' 목록에 수집 DB가 생긴다. 다른 분석 사이트에서 '크롤링 DB에서 선택'으로 바로 쓰거나, 데이터 다운로드에서 '토큰 분석용 데이터(token_data) 포함'을 켜서 받는다",
    ],
    "kemkim": [
        "kemkim.knpu.re.kr → 왼쪽 '새 프로젝트'",
        "'크롤링 DB에서 선택'(수집 DB의 토큰화 파일) 또는 '토큰 CSV로 새로 분석'(토큰화 CSV 업로드), 이미 있는 결과면 '결과 zip 업로드'",
        "분석 설정: '분석 시작일', 기간 단위(1년·반기·분기·1개월·1주·1일 — 기간이 최소 2구간으로 나뉘어야 분석된다. 예: 1년치 데이터면 '1개월'이나 '분기', 1년 단위는 불가), '상위 단어 개수'(기본 500), '시간 가중치'(기본 0.1), '분할 기준', 필요하면 '비일관 단어 필터링'. 종료일 입력칸은 없다(데이터 끝까지 분석)",
        "'프로젝트 만들기' → 'KEM (DoV)'·'KIM (DoD)' 탭의 사분면에서 강한/약한/잠재/알려진 신호 확인, 점을 누르면 '단어 정보'에 기간별 추이",
        "분석은 서버 '작업'으로 실행된다: 시작 버튼 위 '실행 시점'에서 '바로 실행' 또는 '예약'(날짜·시각 지정 → '예약 등록'). 왼쪽 사이드바 '작업 목록'에서 진행·대기·예약·완료·실패 작업을 보고, 작업을 누르면 진행 상황 창(단계·진행 로그)이 열린다. 창을 닫거나 다른 기기에서 들어와도 이어서 보인다. 진행 상황 창에서 '작업 중단'(하위 프로세스까지 종료), 예약은 '지금 실행'·시각 변경·취소, 끝난 작업은 '결과 열기'·'다시 실행'(같은 설정·입력, 입력 파일 14일 보관). 한 사이트에서 동시에 2개까지 실행되고 나머지는 차례로 대기한다",
        "오른쪽 '해석' 섹션: 크롤링 DB에서 원본(토큰화 전) CSV를 연결한 뒤 단어별 AI 해석 또는 '신호군 종합 해석'",
        "'내보내기': '현재 화면 PNG로 저장', '원본 결과 zip 다운로드'",
    ],
    "network": [
        "network.knpu.re.kr → '새 프로젝트'",
        "'크롤링 DB에서 선택' 또는 '토큰 CSV로 새로 분석', 결과가 있으면 '결과 zip 업로드'",
        "분석 설정(예: '최소 동시출현', '최대 노드 수') → '프로젝트 만들기'",
        "분석은 서버 '작업'으로 실행된다: 시작 버튼 위 '실행 시점'에서 '바로 실행' 또는 '예약'(날짜·시각 지정 → '예약 등록'). 왼쪽 사이드바 '작업 목록'에서 진행·대기·예약·완료·실패 작업을 보고, 작업을 누르면 진행 상황 창(단계·진행 로그)이 열린다. 창을 닫거나 다른 기기에서 들어와도 이어서 보인다. 진행 상황 창에서 '작업 중단'(하위 프로세스까지 종료), 예약은 '지금 실행'·시각 변경·취소, 끝난 작업은 '결과 열기'·'다시 실행'(같은 설정·입력, 입력 파일 14일 보관). 한 사이트에서 동시에 2개까지 실행되고 나머지는 차례로 대기한다",
        "그래프에서 '필터'(노드 최소 빈도·엣지 가중치·상위 N개), '커뮤니티'(주제 묶음), '네트워크 통계' 확인",
        "'AI 네트워크 분석': '원문 CSV 첨부' 또는 '크롤링 DB 원문 선택' 후 'AI 분석하기'",
        "'현재 화면 PNG로 저장'",
    ],
    "statistics": [
        "statistics.knpu.re.kr → '새 프로젝트'",
        "'크롤링 DB에서 선택' 또는 '원본 CSV로 새로 분석'(원본 CSV 업로드), 결과가 있으면 '결과 zip 업로드'",
        "'플랫폼'과 분석 종류(기사·댓글·통계 등, 워드클라우드는 토큰화 파일 필요)를 고르고 '프로젝트 만들기'",
        "분석은 서버 '작업'으로 실행된다: 시작 버튼 위 '실행 시점'에서 '바로 실행' 또는 '예약'(날짜·시각 지정 → '예약 등록'). 왼쪽 사이드바 '작업 목록'에서 진행·대기·예약·완료·실패 작업을 보고, 작업을 누르면 진행 상황 창(단계·진행 로그)이 열린다. 창을 닫거나 다른 기기에서 들어와도 이어서 보인다. 진행 상황 창에서 '작업 중단'(하위 프로세스까지 종료), 예약은 '지금 실행'·시각 변경·취소, 끝난 작업은 '결과 열기'·'다시 실행'(같은 설정·입력, 입력 파일 14일 보관). 한 사이트에서 동시에 2개까지 실행되고 나머지는 차례로 대기한다",
        "표·차트 확인(표 검색 가능), 표마다 '✦ AI 해석'",
        "오른쪽 'AI 분석' 사이드바의 '분석 리포트'(전체 요약·핵심 발견·변수 관계·가설·방법·한계 점검 또는 질문)와 '대화' 탭",
        "'원본 zip 다운로드', 차트는 PNG 저장",
    ],
    "whisper": [
        "whisper.knpu.re.kr → '새 노트'",
        "음성·영상 파일 선택(mp3·wav·m4a·mp4 등, 파일당 최대 2GB)·언어·모델 선택 후 변환 시작",
        "진행률 확인 → 끝나면 구간별 전사 재생·검색·내보내기",
    ],
    "campus": [
        "campus.knpu.re.kr 접속(구성원 로그인) → 처음 뜨는 '조작법' 창에서 '시작하기'. 아래 '도움말' 버튼으로 다시 볼 수 있다",
        "걷기: W·A·S·D 또는 방향키로 이동, Shift 달리기, Space 점프, 마우스로 끌어 둘러보기(Q·E 회전), 휠로 확대·축소, 땅을 누르면 그 자리로 걸어간다",
        "차: F 키(또는 아래 '차 타기' 버튼)로 타고 내린다. 탄 뒤 W·S 가속·후진, A·D 방향, Space 브레이크, Shift 고속",
        "시점: V 키(또는 '시점' 버튼)로 1인칭·3인칭을 바꾼다. 걸을 때와 차를 탔을 때 모두 된다",
        "지도: 오른쪽 위 작은 지도(모서리를 끌어 크기 조절, 더블클릭하면 기본 크기), M 키로 큰 지도",
        "채팅: Enter 로 입력. 접속자 목록에서 지금 들어와 있는 구성원을 본다",
        "휴대전화: 왼쪽 아래 조이스틱으로 이동, 화면을 끌어 둘러보기, 두 손가락으로 확대·축소",
    ],
    "mcdm": [
        "mcdm.knpu.re.kr(POLYDECISION) → '새 프로젝트'",
        "1. 계층 설계(목표·기준·대안) → 2. 설문지 → 3. 수집(설문 링크 배포·응답 확인) → 4. 결과(가중치·일관성·순위)",
    ],
}


def has_manual(key: str) -> bool:
    """이 서비스의 설명서(manual*.html) 구역이 색인에 있는지."""
    try:
        from . import manual_kb

        return bool(manual_kb.search("사용", key, limit=1))
    except Exception:
        return True


def _domains() -> dict:
    try:
        cfg = json.loads((REPO_ROOT / "services.json").read_text(encoding="utf-8"))
        return {
            k: f"https://{v['prod_domain']}{v.get('public_path', '')}"
            for k, v in cfg["services"].items()
        }
    except Exception:
        return {}


def list_services() -> dict:
    domains = _domains()
    return {
        "count": len(SERVICES),
        "services": [
            {
                **s,
                **FLOWS.get(s["key"], {}),
                **({"how_to": HOW_TO[s["key"]]} if s["key"] in HOW_TO else {}),
                "url": domains.get(s["key"]),
            }
            for s in SERVICES
        ],
    }


# ── 도구 실행 (정의는 registry 와 toolsets/ 에 있다) ──────────────────────────────
# 도구를 더하려면 toolsets/ 에 모듈을 추가하고 @tool 로 등록한다(registry.py 설명 참고).


def tool_prompt(mode: str) -> str:
    return registry.prompt(mode)


def run(mode: str, name: str, args: dict, ctx: registry.Context | None = None) -> dict:
    ctx = ctx or registry.Context(mode=mode)
    ctx.mode = mode
    return registry.run(ctx, name, args)


def step_label(name: str, args: dict) -> str:
    t = registry.get(name)
    return t.step_label(args) if t else name


def is_read(name: str) -> bool:
    """이 도구의 결과를 '실제로 본 본문'으로 치는지(화면 문구 대조 · 파일 미열람 가드)."""
    t = registry.get(name)
    return bool(t and t.reads)


def sources_from(name: str, args: dict, result: dict) -> list[dict]:
    """실제로 읽은 근거만 출처로 모은다(검색 목록만 본 것은 출처가 아니다)."""
    if not isinstance(result, dict) or result.get("error"):
        return []
    if name == "read_doc":
        return [
            {
                "type": "page",
                "id": result.get("id"),
                "title": result.get("title"),
                "url": result.get("url"),
            }
        ]
    if name == "read_file":
        return [
            {"type": "code", "path": result.get("path"), "lines": result.get("lines")}
        ]
    if name == "read_manual":
        return [
            {
                "type": "code",
                "path": result.get("path"),
                "lines": result.get("title") or result.get("lines"),
            }
        ]
    return []


def seen_refs(name: str, result: dict) -> set[str]:
    """답변에 인용해도 되는 경로 · 문서 id (검색 결과에 나온 것 포함)."""
    refs: set[str] = set()
    if not isinstance(result, dict):
        return refs
    for key in ("results", "hits", "sections"):
        for r in result.get(key) or []:
            if r.get("path"):
                refs.add(r["path"])
            if r.get("id"):
                refs.add(r["id"])
    if result.get("path"):
        refs.add(result["path"])
    if result.get("id"):
        refs.add(result["id"])
    for s in result.get("services") or []:
        if s.get("code"):
            refs.add(s["code"])
        for m in s.get("manuals") or []:
            refs.add(m)
    base = result.get("path")
    if name == "list_dir" and base:
        for f in result.get("files") or []:
            refs.add(str(Path(base) / f) if base != "." else f)
    return refs


def service_brief() -> str:
    """시스템 프롬프트에 넣는 짧은 서비스 지도(입력 → 출력 · 기본 절차)."""
    domains = _domains()
    out = []
    for svc in SERVICES:
        key = svc["key"]
        if key not in FLOWS:
            continue
        f = FLOWS[key]
        lines = [
            f"■ {svc['name']} ({domains.get(key, '')}) — {f['use_for']}",
            f"  입력: {f['input']}",
            f"  출력: {f['output']}",
        ]
        for i, step in enumerate(HOW_TO.get(key, []), 1):
            lines.append(f"  {i}) {step}")
        out.append("\n".join(lines))
    return "\n".join(out)
