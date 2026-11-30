# uvicorn app.main:app --host 0.0.0.0 --port 8012 --reload

import os

import uvicorn

if __name__ == "__main__":
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=int(os.getenv("PORT", 8012)),
        workers=1,  # 접속자 위치를 프로세스 메모리에 두므로 반드시 1개
        log_level="warning",
        access_log=False,
    )
