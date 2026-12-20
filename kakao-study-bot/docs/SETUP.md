# 설치·운영 가이드

전체 흐름: **제휴 신청(최대 30일 대기) → 봇 생성 → 서버 가동 → 방에 초대 → 첫 테스트 → 상시 가동**.
승인을 기다리는 동안 `npm run sim`으로 기능을 미리 써 보고 방 사람들에게 보여 줄 수 있다.

## 1. 제휴 신청

- 신청: https://with.kakao.com/proposition?type=service&page=chatbot ([공식 문서](https://developers.kakao.com/docs/ko/bot/common)의 '제휴 신청' 링크)
- 문안: [PARTNERSHIP.md](PARTNERSHIP.md) 초안 사용.
- 카카오가 검토 후 **30일 내** 입력한 메일로 회신한다.

## 2. 봇 만들기 (승인 후)

1. **카카오비즈니스 통합 계정**을 만들고 카카오톡 계정과 연결한다. 이 계정으로 [카카오디벨로퍼스](https://developers.kakao.com)에 로그인한다.
   - **봇을 만든 계정만 방에 봇을 초대할 수 있다.** 오픈채팅방 방장 계정으로 진행할 것.
2. 디벨로퍼스에서 **앱 생성** → 앱 관리 > [제품 설정] > [카카오톡 봇] > [봇] > **봇 생성**.
   - 이름(10자 이내)·검색용 ID(2~15자, 한글/영문 소문자/숫자/`-` `_`)는 **나중에 못 바꾼다.** 예: 이름 `변리봇`, ID는 방 이름과 무관한 중립적인 것.
   - 설명 20자 이내, 아이콘은 나중에 수정 가능.
3. 같은 화면에서 **봇 인증 토큰**을 복사해 둔다. (재발급하면 이전 토큰은 즉시 무효)
4. **호출 허용 IP 등록**(필수): [어드민 키 바로가기] > 호출 허용 IP에 **봇 서버의 공인 IP**를 넣는다. 서버에서 `curl -s https://ifconfig.me`로 확인.

## 3. 서버 준비

어디서 돌릴지는 [DESIGN.md §4](DESIGN.md#4-호스팅과-비용) 참고. 권장: **집 PC로 시작 → 불편하면 월 4~6달러 VPS**.

### 공통

```bash
node -v                      # v22.13 이상 필요 (https://nodejs.org 에서 22 LTS 이상)
cd kakao-study-bot
npm test                     # 31 pass 확인
cp .env.example .env         # BOT_TOKEN 입력, MODE=gateway 유지
cp config.example.json config.json   # 봇 이름(botName)을 2단계에서 만든 이름과 같게
npm start
```

로그에 `gateway READY`가 찍히면 연결 성공. 실패 시:

| 로그 | 원인 | 조치 |
|---|---|---|
| `gateway closed` code `4001` 후 종료 | 토큰 오류 | `.env`의 `BOT_TOKEN` 확인·재발급 |
| code `4004` 후 종료 | 같은 토큰으로 다른 프로세스가 접속 | **봇 프로세스는 한 곳에서만** 실행 |
| code `4011` 반복 | 카카오 측 인증 일시 불가(문서에 없는 코드, 실측) | 자동 재시도. 계속되면 승인·봇 상태 확인 |
| 콜백 실패 `-401` 류 | 토큰/허용 IP 문제 | 허용 IP가 현재 공인 IP와 같은지 확인 |

### 리눅스 상시 가동 (VPS·미니PC)

```bash
sudo useradd -r -m -d /opt/kakao-study-bot bot
sudo cp -r kakao-study-bot/. /opt/kakao-study-bot/ && sudo chown -R bot:bot /opt/kakao-study-bot
sudo chmod 600 /opt/kakao-study-bot/.env
sudo cp /opt/kakao-study-bot/deploy/kakao-study-bot.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now kakao-study-bot
journalctl -u kakao-study-bot -f        # 로그
```

### 윈도우·맥 집 PC

- 가장 단순: 터미널에서 `npm start` 띄워 두기. PC 절전 모드는 끌 것.
- 자동 시작: 윈도우는 작업 스케줄러(로그온 시 `npm start` 실행, 실패 시 다시 시작), 맥은 launchd. 필요하면 [LOCAL_PROMPT.md](LOCAL_PROMPT.md) 프롬프트로 Claude Code에게 맡긴다.
- **가정용 회선은 공인 IP가 바뀔 수 있다.** 봇이 갑자기 답을 안 하면 `curl -s https://ifconfig.me` 결과와 허용 IP를 비교.

### (선택) 웹훅 모드

카카오는 운영 환경에 웹훅을 권장한다(연결 유지 불필요). 공개 HTTPS URL이 있으면 전환:

1. `.env`: `MODE=webhook`, `WEBHOOK_HEADER_VALUE=`에 긴 무작위 값(`openssl rand -hex 24`).
2. 공개 URL 확보: 집 PC면 Cloudflare Tunnel(무료, 포트 개방 불필요) 등으로 `https://<도메인>/kakao/webhook` → `localhost:8080` 연결.
3. 디벨로퍼스 [봇] > [웹훅 등록]: URL 입력, 헤더에 `x-bot-secret` / 같은 값.
4. 웹훅을 등록하면 게이트웨이는 못 쓴다. 되돌리려면 웹훅 삭제 후 `MODE=gateway`.

허용 IP는 웹훅이어도 그대로 필요하다(봇 → 카카오 API 호출 IP 기준).

## 4. 방에 초대하고 첫 테스트

1. 오픈채팅방 > 우측 상단 메뉴(☰) > **[챗봇 beta]** > 봇 초대.
2. 봇이 인사말을 보내면 성공. **처음 초대한 사람이 자동으로 봇 관리자**가 되고, 그 방에 자동 메시지(아침 브리핑·정기 퀴즈·밤 랭킹)가 켜진다.
3. 테스트 체크리스트 (결과를 기록해 두면 이후 판단에 쓸모 있음):
   - [ ] `ㅊㅊ` → 출석 응답이 오는가? **안 오고 `@변리봇 ㅊㅊ`만 된다면** 봇이 멘션 메시지만 받는 구조다 → 방 공지에 "@변리봇 + 명령" 사용법을 올리고, 명령어 버튼(아래 5)을 적극 안내.
     정확히 보려면 `.env`에 `LOG_LEVEL=debug`로 띄우고 일반 대화를 보내 본다: `"msg":"event","t":"MESSAGE_CREATE"` 줄이 찍히면 모든 메시지를 받는 것(본문은 기록하지 않음). 확인 후 `info`로 되돌릴 것.
   - [ ] `오늘 날씨 춥네` 같은 일반 대화에 반응하지 않는가?
   - [ ] `퀴즈` → `힌트` → `정답 …` → 점수 반영
   - [ ] `관리 상태` → 관리자 응답 (다른 계정으로 하면 거절돼야 함)
   - [ ] 다음 날 07:00 아침 브리핑 도착
4. 관리자를 바꾸거나 여러 명 두려면: 각자 방에서 `내키` → 나온 키를 `.env`의 `OWNER_KEYS=키1,키2`에 넣고 재시작.

## 5. 마무리 설정

```bash
npm run register        # 입력창 명령어 버튼 11개 + 도움말 페이지 등록 (허용 IP에서 실행)
```

방에서(관리자):

```
관리 디데이 1차 2027-02-20 제64회 변리사 1차     ← 실제 시험일은 공고 확인 후 입력
관리 디데이 2차 2027-07-24 제64회 변리사 2차
관리 브리핑 끄기                                  ← 자동 메시지 끄기 (켜기로 복구)
관리 상태
```

위 날짜는 **형식 예시일 뿐 실제 일정이 아니다.** Q-Net 변리사 시험 공고에서 확인해 넣을 것.

시간·과목 비중 등은 `config.json`에서 바꾸고 재시작:

| 키 | 기본값 | 의미 |
|---|---|---|
| `dayStartHour` | 4 | 공부일이 바뀌는 시각 |
| `schedule.morning` / `night` | 07:00 / 23:30 | 아침 브리핑 / 밤 랭킹 |
| `quiz.schedule` | 12:30, 21:00 | 정기 퀴즈 (`[]`이면 끔) |
| `quiz.laws` | 특허 3·상표 2·디자인 2·민법 2·실용 1·민소 1 | 출제 비중 |
| `weather` | 서울 | `enabled: false`로 끔 |
| `rankingMentions` | true | 랭킹에서 닉네임 없는 사람을 멘션할지 |
| `welcomeOnJoin` | true | 새 멤버 입장 환영 |

## 6. 운영

- **백업**: 매일 04:05 `data/backups/bot-YYYY-MM-DD.sqlite` 생성, 14일 보관(`BACKUP_KEEP`). 서버를 옮길 땐 `data/bot.sqlite`만 복사하면 된다(프로세스 정지 후).
- **법령 갱신**: 개정 시행이 있거나 시험 공고 기준일이 정해지면
  ```bash
  npm run fetch-laws && npm test     # data/laws/*.json 갱신 → 재시작
  ```
  각 조문 응답 하단에 `[시행 YYYY-MM-DD 기준]`이 붙으니, 시험 기준일과 다르면 방에 공지할 것.
- **쿼터**: 디벨로퍼스 [쿼터] 화면에서 확인. 이 봇의 자동 메시지는 방당 하루 4~6건이라 전송 API 1,000건/일과 거리가 멀다.
- **광고 금지**: 봇으로 광고성 메시지를 보내면 이용 제한 대상이다(공식 정책). 강의·교재 홍보 문구를 넣지 말 것.
- **토큰 유출 시**: 디벨로퍼스에서 즉시 재발급 → `.env` 교체 → 재시작.
- **봇 내보내기**: 방에서 봇을 내보내면 그 방은 비활성 처리되고 자동 메시지도 멈춘다. 다시 초대하면 기록은 그대로 이어진다.
