# Pixel Raid Server

Node.js 24 이상에서 실행합니다. `.env`가 있는 환경은 기존 값을 사용합니다. 첫 실행 환경에서는 `.env.example`을 복사하고 `JWT_SECRET`에 32바이트 이상의 개발용 값을 입력합니다.

~~~bash
npm ci
npm start
~~~

- REST 명세와 테스트 호출은 [Swagger UI](http://127.0.0.1:3000/api-docs/)에서 확인합니다. REST 주소는 `/api/v1`입니다.
- 게임 서버는 같은 포트에서 `/api/rooms`와 Socket.IO를 제공합니다. Unity는 REST 로그인 응답의 `accessToken`을 방 API의 Bearer 토큰과 Socket.IO 연결의 `auth.token`에 그대로 전달합니다.
- `/health`는 프로세스 상태, `/ready`는 게임 저장소 상태, `/api/ready`는 REST API의 MySQL 준비 상태를 확인합니다. `DB_STORAGE=memory`는 게임 저장소를 메모리로 설정하며 REST는 MySQL을 사용합니다.
- `npm test`는 자동 테스트를 실행합니다. REST의 MySQL 통합 테스트는 `npm run test:api`, 4인 브라우저 테스트는 개발 B 절의 명령으로 실행합니다.

## 개발 B 게임 서버

Windows에서도 같은 서버를 실행할 수 있습니다.

~~~powershell
npm.cmd ci
# 처음 설정할 때만 .env.example을 .env로 복사합니다.
# .env의 JWT_SECRET에 로컬 개발용 값을 입력합니다.
npm.cmd start
npm.cmd test
~~~

- 기본 주소는 http://127.0.0.1:3000 입니다. 상태 확인은 GET /health를 사용합니다.
- GET /api/rooms와 POST /api/rooms는 Authorization Bearer JWT를 받습니다. Socket.IO는 auth.token에 같은 JWT를 받습니다.
- JWT는 HS256과 숫자 userId, 문자열 nickname을 사용합니다. 팀 로그인 API와 JWT_SECRET을 맞춥니다.
- 브라우저 프론트의 주소를 CLIENT_ORIGINS에 지정합니다. 여러 주소는 쉼표로 구분합니다.
- 통합 테스트가 자체 테스트 JWT를 발급하고 클라이언트로 접속합니다.
- 게임 중에는 연결이 끊기기 전에 사용했던 JWT로 30초 안에 재접속하고 같은 방에 `room:join`을 보냅니다. 성공 응답의 `attemptId`와 `nextSeq`에서 입력을 이어갑니다.

### 이번에 받은 기준 문서

- API · DB · ERD는 각각 `THE_LAST_RAID_API-1.html`, `THE_LAST_RAID_DB-1.html`, `THE_LAST_RAID_ERD-1.html`을 기준으로 합니다. 접미사 없는 이전본과 내용이 다릅니다.
- 게임 진행과 B 담당 범위는 `THE_LAST_RAID_GAME__.html`과 `THE_LAST_RAID_.html`을 참고합니다. 서버 정의서의 REST 11개, 회원가입·JWT 전환, Socket.IO 이름과 경로는 팀 합의 항목입니다.
- `github_guide.html`과 `-1`, `-2`는 동일합니다. `boss-raid-api.html`과 `boss-raid-api-1.html`도 동일하며 기존 JWT·Socket.IO 계약의 참고본입니다.
- `THE_LAST_RAID____.html`과 `THE_LAST_RAID____-1.html`은 동일합니다. `_____.html`은 제목이 비슷하지만 내용이 다른 모션 자료입니다. `_.html`, `__.html`, `___.html`, `THE_LAST_RAID_STAGE1_V11.html`도 서로 다른 그래픽 참고 자료입니다.

### B 서버 로컬 연동

1. `room:join` → `lobby:ready` → 방장 `game:start`. 접속 중인 4명이 준비하면 모두 Lv.1, 무직, 무장비로 바로 1-1에 진입합니다. 방 생성 후 방장이 아직 소켓으로 입장하지 않았다면 30초간 방장 자리를 예약합니다. 시간이 지나면 먼저 들어온 참가자가 방장을 맡습니다.
2. `stage:start`와 `game:snapshot`의 `attemptId`를 사용합니다. `input:move`, `input:attack`, `input:cast`에 시도 ID와 플레이어별 증가하는 정수 `seq`를 전달합니다.
3. `chest:open`에 현재 `attemptId`를 전달합니다. 1-1~1-4에서 상자당 한 명에게 아직 배정되지 않은 직업을 지급하고, 1-5~1-9에서는 레이드 인벤토리에 무기 1개를 지급합니다. `loot:result`의 `recipientId`는 실제 수령자입니다. 장착은 본인 인벤토리의 `inventoryId`로 `loot:equip`을 호출합니다.
4. 1-10, 2-10, 3-10, 4-10에서는 4명이 레벨업하며 개인별 `player:levelup`에서 증강 후보 3개를 받습니다. `card:pick`에 현재 `attemptId`와 후보 `index`를 전달합니다. 새 일반 스킬을 배우면 Q/W/E 중 하나, 궁극기를 배우면 R을 `slot`으로 전달합니다. 스킬 강화에는 슬롯을 생략합니다. 이미 사용 중인 슬롯의 스킬은 보유 목록에 남고 슬롯만 해제됩니다. 본인 스킬은 `skill:changed`와 재접속 스냅샷으로 받습니다. 보상 및 카드 선택 완료 후 방장이 `portal:enter`로 진행합니다. 전멸 후에는 네 명이 접속한 상태에서 방장이 `stage:retry`로 같은 스테이지를 다시 시작합니다. 두 요청 모두 현재 `attemptId`를 받습니다.

로컬에서 1-1~4-10까지 임시 해골·슬라임·골렘·늑대 AI를 사용합니다. 1-10, 2-10, 3-10의 증강을 마치면 다음 종족 구간으로 이동하며, 4-10 이후에는 미구현인 5-1 진입이 차단됩니다. 슬라임 군주는 강타와 산성 지대를, 고대 암석 골렘은 지진과 낙석을, 붉은 달의 늑대왕은 돌진과 둔화 울부짖기를 번갈아 사용합니다. 늑대 돌진은 전조 위치로 이동하며 `boss:dash`를 전송합니다. 체력·피해·전조 수치는 검증용입니다. MySQL에서 DRAFT 스테이지는 개발용 설정을 명시적으로 켠 경우에만 진입할 수 있습니다. 장비 목록은 DB 정의서의 무기 28종을 사용합니다. 로컬 기본값은 메모리 저장소와 기존 JWT·Socket.IO 진입점입니다. MySQL 모드는 아래에 설명하며, 실제 RDS 배포와 최신 25개 REST·raw WebSocket 계약 연동은 남아 있습니다. 직업당 기본 Q 스킬과 추가 증강 후보 2종을 연결했습니다. 탱커는 직업 배정 시 Q에 도끼 휘두르기, R에 절대방어를 받습니다. 이후 R에 버서커 모드를 배우면 절대방어의 슬롯이 비워집니다. 서버는 회전베기의 연속 범위 타격, 파이어볼 화상, 체인 라이트닝 연속 타격, 방패 돌진과 기절, 버서커의 공격력·이동속도·피해 감소를 판정합니다. 돌진 및 기절은 `player:dash`와 `boss:stunned`로 전달합니다. Lv.3부터 마법사는 이동을 둔화시키는 아이스 스피어를, 궁수는 6초 동안 독 피해를 주는 독화살을 증강 후보로 받을 수 있습니다. Lv.4부터 검사는 돌진 중 0.3초간 보호받는 돌진 베기를, 탱커는 6초간 실제 준 피해의 25%를 회복하는 피의 갈증을 증강 후보로 받을 수 있습니다. 돌진 거리와 공격 피해는 검증용입니다. 나머지 스킬과 고유 효과, 진화, 이후 스테이지의 AI와 밸런스가 남아 있습니다.

검기와 다크 오브는 목표 방향으로 날아가며, 다발 사격은 화살 5발의 적중을 각각 계산합니다. 폭탄 화살은 충돌하거나 목표 지점에 도달하면 폭발합니다. 프론트는 `fx:projectile`의 출발점·방향·속도·사거리와 `fx:explosion`의 위치·범위로 연출하고, HP 변화는 서버의 `fx:hit`를 사용합니다.

아이템 양도 제안은 같은 직업의 팀원을 전제로 합니다. 현재 레이드는 직업을 중복 없이 배정하므로, 양도 대상을 어떻게 허용할지는 팀 결정이 필요합니다.

보상 구간에는 `skill:slot`에 `{ attemptId, skillId, slot }`을 보내 보유 스킬을 재편성할 수 있습니다. `skillId`는 숫자이며 `slot: null`은 해제입니다. 일반 스킬은 Q/W/E, 궁극기는 R에만 배치할 수 있고, 기존 스킬이 있는 슬롯에 배치하면 기존 스킬의 슬롯만 해제됩니다. 서버는 반영된 목록을 본인에게 `skill:changed`로 전달합니다. 변경 내용은 MySQL 모드에서 저장되며 재접속 스냅샷에서도 확인할 수 있습니다. 전투 중과 이전 시도 ID로는 변경할 수 없습니다.

### 협동 필살기

탱커가 R 절대방어를 쓰면 시전 위치에 반경 145, 5초 방벽이 생깁니다. 보스 최대 HP의 30%만큼 누적 피해를 주면 게이지가 차며, 네 명이 모두 접속·생존하고 방벽 범위 안에 있으면 G 버튼에서 `combo_start`를 보낼 수 있습니다.

`combo_started`의 `comboId`와 `keys`를 사용해 각 참가자가 `combo_input`을 보냅니다. 두 요청에 현재 `attemptId`와 증가하는 `seq`가 필요합니다. 로컬 검증 규칙은 3초 이내에 네 명이 각각 Q/W/E/G를 순서대로 입력하는 것입니다. 방벽 잔여 시간이 더 짧으면 그 시간이 제한입니다. 성공 시 보스 최대 HP의 35%를 피해로 적용합니다. 방벽 범위를 벗어나거나 연결이 끊기고, 제한 시간이 지나면 피해 없이 종료합니다. 시작할 때 게이지를 소비하며 협동 필살기 자체의 피해는 게이지를 충전하지 않습니다.

클라이언트는 `barrier_state`, `combo_started`, `combo_progress`, `combo_resolved`와 `game:snapshot.coop`를 이용해 UI를 표시할 수 있습니다. 발동 조건의 수치는 로컬 검증용이며 픽셀 연출과 입력 UI는 프론트 연동이 필요합니다.

### EC2에서 MySQL 저장소 사용

`GET /health`는 서버 프로세스 응답, `GET /ready`는 저장소 준비 상태를 확인합니다. MySQL 사용 시 준비 확인에 실패하면 503을 반환합니다. EC2에서 연결만 점검할 때는 `npm run check:db`를 실행합니다. 게임 서버와 연결 점검 도구 모두 같은 DB 환경변수와 RDS CA 파일을 사용합니다.

네트워크 포트 없이 전투와 4인 레이드 상태 전이를 검증하려면 `npm run test:local`을 실행합니다. 이 테스트는 로컬 Socket.IO 어댑터를 대신하는 테스트 더블을 사용합니다. 브라우저나 실제 MySQL을 사용하는 테스트 명령은 아래에 있습니다.

빈 개발 DB에 [인프라 저장소의 schema.sql](https://github.com/DB-Programming-Project/pixel-raid-infra/blob/feat/mysql-schema/db/schema.sql)을 먼저 적용합니다. EC2의 실행 환경에 `DB_STORAGE=mysql`, `DB_HOST`(RDS 엔드포인트), `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL_CA`(EC2에 있는 RDS CA 번들 경로)를 설정합니다. 전용 애플리케이션 계정을 사용합니다. 로컬 기본값은 `DB_STORAGE=memory`입니다.

MySQL 모드에서 JWT의 `userId`는 DB에 이미 존재하는 `users.id`여야 합니다. 시작 시 테이블 연결을 검증하며, 방장이 레이드를 시작하면 판과 참가자를 저장합니다. 직업 추첨·무기 보상·인벤토리는 단일 트랜잭션으로 커밋하고 무기 교체도 저장합니다. 레이드 진행 상태는 전투 메모리와 DB 보상 기록을 함께 사용합니다. 증강 후보, 선택 결과와 QWER 편성은 MySQL에 저장합니다. 전투 시도는 시작 시 ACTIVE로 기록하고 전멸하면 FAILED로 변경합니다. 재도전은 같은 스테이지에 새 시도를 기록하며 클리어 보상은 성공한 시도에만 연결합니다. 서버 재시작 후 기존 전투 복구는 별도 작업입니다.

DB 초기 데이터는 `DRAFT`입니다. 검증된 스테이지만 발행합니다. 임시 전투 수치로 별도 개발 DB를 검증할 때만 `DB_ALLOW_DRAFT=true`를 설정할 수 있습니다. 실제 연동은 1-1 직업 상자 개봉 후 `rewards`와 `run_players`, 1-5 무기 보상과 장착 후 `inventory`를 조회해 확인합니다.

#### 저장 검증 테스트

스키마와 초기 데이터가 있는 개발 DB에서 앱과 동일한 `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL_CA`를 설정합니다. 검증용으로 이미 존재하는 네 계정의 `users.id`를 쉼표로 구분해 `DB_TEST_USER_IDS`에 넣고 다음 명령을 실행합니다. .env를 사용하는 경우 비밀번호는 로컬 파일에만 저장합니다.

~~~bash
node --env-file-if-exists=.env --test --test-name-pattern='MySQL persists' test/raid.test.js
~~~

이 테스트는 1-1~1-10을 실제 소켓으로 진행하고, 서버와 연결 풀을 닫은 뒤 새 DB 연결에서 직업 보상 4건, 무기 보상과 장착 상태, 4명의 증강 선택과 슬롯 저장 결과를 조회합니다. 성공 시 검증한 레이드 ID를 출력합니다. 각 실행은 검증용 레이드 기록을 개발 DB에 남깁니다. `DB_TEST_USER_IDS`를 설정하지 않으면 기본 테스트에서는 MySQL 검증을 건너뜁니다.

### 로컬 4인 브라우저 검증

`pixel-raid-client`를 이 저장소와 같은 상위 폴더에 받습니다. 이 저장소에서 `npm ci` 후 `node scripts/local-online.mjs`를 실행합니다. 로컬 주소와 테스트 JWT 네 개가 터미널에 표시됩니다. 기본 포트 3000이 사용 중이면 `RAID_LOCAL_PORT`로 다른 번호를 지정할 수 있습니다.

Windows에서 `node scripts/test-online.mjs`를 실행하면 Edge의 브라우저 탭 네 개로 로비·전투·보상·재접속을 검증합니다. Edge 경로가 다르면 `RAID_TEST_BROWSER`에 실행 파일 경로를 지정합니다. 사용자 프로필과 실제 RDS 계정은 사용하지 않습니다.

## 개발 A REST 서버

서버 기능 정의서 V1.1과 Unity 변경 확정본의 개발자 A 범위입니다. Express에서 인증·방·보상·장비·증강·랭킹 API를 제공하고, MySQL에서 참가자와 진행 기록을 관리합니다.

### 기존 DB에 연결

기존 The Last Raid MySQL 스키마를 사용합니다. 연결 정보는 프로젝트의 `.env`에서 읽습니다.

1. `npm ci`로 의존성을 설치합니다. 기존 `.env`에 `.env.example`의 새 항목을 추가합니다. `JWT_SECRET`은 `openssl rand -hex 32`로 생성하고 같은 환경의 서버가 공유합니다.
2. `npm run db:check`로 연결하고 `npm run db:status`로 기존 18개 테이블과 추가 컬럼·고유키 상태를 확인합니다.
3. DB 점검에서 적용 전으로 나온 변경을 적용할 때는 기존 DB의 스냅샷을 만들고 해당 [SQL 파일](sql/)을 번호순으로 적용합니다. 일부 구조가 다르면 해당 테이블의 `SHOW CREATE TABLE` 결과를 SQL과 비교합니다. 다음 명령의 호스트, 포트, 사용자, DB 이름은 연결 환경에 맞춥니다.

   ```bash
   mysql --protocol=TCP -h DB_HOST -P DB_PORT -u MIGRATION_USER -p DB_NAME < sql/001-accounts.sql
   ```

4. `npm run db:status`를 다시 실행하고 `npm start`로 서버를 시작합니다. `GET /api/ready`로 REST API의 DB 연결과 필수 변경 컬럼의 조회 가능 여부를 확인합니다.

Unity 확정본용 SQL 005–007은 무기 바닥 상태, 자동 전환 결과, 해골 10종 이름을 반영합니다. 007은 대기 중인 궁극기 후보를 일반 스킬로 교체하고 기존 R 슬롯을 해제합니다. 이전 습득·지급 기록은 보존합니다.

초기 SQL 001–004는 회원가입 정보, 종료 시각, 전투 결과의 재처리 방지 키, 보상 지급 버전을 저장합니다. 기존 계정과 마스터 데이터를 그대로 사용합니다. `test/schema-v1.sql`은 격리 테스트에서 사용하는 원본 스키마와 초기 데이터입니다.

### REST API

서버를 실행한 뒤 [Swagger UI](http://127.0.0.1:3000/api-docs/)에서 요청·응답을 확인할 수 있습니다. 로그인 응답의 `accessToken`을 **Authorize**에 입력하고 **Try it out**으로 호출합니다. OpenAPI JSON은 `/api-docs/openapi.json`에서 제공합니다.

기능 정의서 06장의 11개 MVP 경로를 적용했습니다. 경로 앞에 `/api/v1`을 붙입니다. 인증이 필요한 경로에는 로그인 응답의 토큰을 `Authorization: Bearer <accessToken>`으로 보냅니다. 방·보상·장비·증강 변경에는 `Idempotency-Key`로 UUID를 보내고 재시도할 때 동일 요청에 같은 키를 사용합니다.

| 메서드 | 경로 | 요청 데이터 |
| --- | --- | --- |
| POST | `/auth/register` | `loginId`, `password`, `nickname` |
| POST | `/auth/login` | `loginId`, `password` |
| POST | `/auth/logout` | `{}` |
| GET | `/me` | |
| POST | `/runs` | `{}` |
| POST | `/runs/join` | `roomCode` |
| GET | `/runs/:runId` | |
| POST | `/runs/:runId/rewards/:rewardId/open` | `{}` |
| POST | `/runs/:runId/inventory/:inventoryId/equip` | `{}` |
| POST | `/runs/:runId/augments/:offerId/select` | `optionId`, 일반 슬롯이 모두 찼을 때 교체할 `slot` |
| GET | `/rankings` | `page`, `limit` 쿼리 옵션 |

DB의 BIGINT 식별자와 `version`은 JSON 문자열입니다. 직업·아이템·스킬·스테이지 마스터 ID는 숫자입니다. 닉네임은 중복 가능하고 로그인 ID는 대소문자 구분 없이 고유합니다. JWT 유효 시간은 1시간입니다.

### Unity 연동

- 로그인 응답의 `userId`와 JWT의 `sub`는 기존 문자열 ID입니다. 새로 발급하는 JWT에는 게임 서버가 요구하는 숫자 `userId`와 DB에 저장된 `nickname`도 포함됩니다. 변경 전 발급받은 토큰은 다시 로그인해 갱신합니다.
- 게임 서버는 JavaScript의 양의 안전 정수 ID(최대 9,007,199,254,740,991)를 받습니다. 더 큰 ID는 REST 전용 토큰을 발급해 계정을 정확히 구분합니다. REST는 로그아웃 즉시 세션을 폐기합니다. 현재 게임 서버의 방 API와 소켓 연결은 서명과 만료를 검사하므로, 로그아웃한 토큰의 새 게임 접속도 만료까지 가능하며 즉시 폐기하려면 B 쪽 세션 검증 연동이 필요합니다.
- WebGL 페이지의 정확한 출처(스킴, 호스트, 포트)를 `CLIENT_ORIGINS`에 등록하면 REST와 게임 서버 양쪽에서 허용합니다. REST 전용 출처는 `CORS_ORIGINS`로 추가할 수 있습니다.
- REST 증강에서 일반 스킬을 처음 배울 때는 `slot`을 생략하면 빈 자리 순으로 `Q → E → C`를 채웁니다. 빈 자리가 있을 때 직접 지정하려면 다음 빈 자리와 일치해야 합니다. 세 자리가 모두 차면 교체할 키가 필요합니다. 직업당 일반 스킬 8종이 후보이며, 궁극기 지급 시점이 확정될 때까지 `R`은 비워 둡니다. 강화·진화에는 슬롯을 생략합니다.
- 저장된 스킬의 첫째·둘째·셋째 일반 자리는 DB에서 각각 `Q/W/E`입니다. A의 응답·커밋 알림·개인 상태 조회에서는 각각 `Q/E/C`로 표시합니다. 기존 슬롯에 관한 DB 마이그레이션은 필요 없습니다. 실시간 `input:cast`와 카드 선택 이벤트의 키 처리는 개발 B 절의 계약을 따릅니다.

#### 보상과 진행

- 직업 상자는 미배정 참가자와 남은 직업에서 각각 균등 추첨합니다. 무기 상자는 생성 시 일반·희귀·영웅·전설 등급을 55/30/12/3%로 확정합니다. 60px 안에서 열면 파티 직업의 무기가 바닥에 남고, 그 직업이 50px 안에서 주워야 인벤토리에 들어갑니다. 받을 직업이 없으면 건너뜁니다.
- 증강 후보는 개인별 최대 세 개입니다. 보유 스킬 Lv.2부터 진화 후보가 될 수 있습니다.
- 인증된 사용자에게 완료·실패 레이드의 식별자, 결과, 최고 클리어 스테이지, 종료 시각을 제공합니다. 완료 우선, 최고 클리어 스테이지 내림차순, 종료 시각과 레이드 ID 오름차순입니다.

### 실시간 서버에서 호출할 저장 함수

| 모듈 | 함수 | 계약 |
| --- | --- | --- |
| [auth](src/services/auth.js) | `authService({ secret }).verifyToken(token)` | 서명·issuer·audience·만료·세션 폐기를 검사하고 `userId`, `nickname` 반환 |
| [lobby](src/services/lobby.js) | `setReady`, `leave` | `runId`, 인증된 `actorId`, UUID `requestId`. 준비는 `ready` 추가 |
| [progress](src/services/progress.js) | `start`, `retry` | 방장·현재 상태 검사와 시도 생성. 재도전은 `expectedStageId` 추가 |
| [progress](src/services/progress.js) | `commitStageClear`, `commitStageFailure` | `runId`, `attemptId`, `serverResultId`. 확정 결과를 저장하고 재전송 시 저장된 응답 반환 |
| [rewards](src/services/rewards.js) | `claimReward` | `runId, rewardId, actorId, requestId`. 무기 개봉 시 서버가 산출한 `interaction: { attemptId, distancePx }` 필요 |
| [weapon-drops](src/services/weapon-drops.js) | `pickupWeapon` | B의 `loot:pickup` 판정 후 동일 인자 전달. 중복 요청에도 인벤토리 1개만 생성 |
| [progress](src/services/progress.js) | `advanceAfterReward({ runId, attemptId })` | B가 각성 연출 종료 또는 습득 2.5초 뒤 호출. `SKIPPED`는 즉시 호출. 1-10의 모든 증강 선택 뒤에는 `mode=PRACTICE` 반환 |
| [state](src/services/state.js) | `loadPlayerState({ userId, runId })` | 공용 방 상태와 요청 계정의 인벤토리·스킬·증강·현재 보상 조회 |

무기 개봉 REST 경로는 `mountApi(app, { getRewardInteraction })`에서 서버 위치 조회 콜백을 받습니다. 인자는 `{ runId, actorId, rewardId, attemptId }`이며 서버 메모리에서 확인한 `{ attemptId, distancePx }`를 반환합니다. 연동 전에는 HTTP 409 `POSITION_REQUIRED`입니다. 클라이언트가 보낸 좌표나 거리는 허용하지 않습니다. 자동 진행을 너무 일찍 호출하면 `ADVANCE_DELAY`가 반환됩니다. B는 남은 시간 뒤 같은 시도 ID로 재호출할 수 있습니다.

1-10 이후에는 캠페인 기록을 완료 처리하고 마지막 스테이지를 10으로 보존합니다. 연습장 전투에는 DB 시도·상자·레벨 보상을 생성하지 않습니다. 4마리 출현·재생성, 1.5초 타이머, HP·피해와 스냅샷은 B의 메모리 상태입니다.

결과 ID는 같은 시도의 결과를 재전송하는 동안 유지합니다. `mountApi(app, { auth, onCommitted })`의 콜백은 보상 개봉, 장착, 증강 선택에서 실제 변경이 커밋된 뒤 `{ action, runId, actorId, result }`를 받습니다. 게임 서버에서 이 저장 계약을 채택할 때는 `result`의 버전과 대상 ID로 방송을 구성하고, 개인 증강 후보는 해당 `playerId`에 전달합니다.

### EC2와 WebGL

- EC2에 시스템용 Node.js 24와 서비스 계정을 준비하고 [systemd 유닛](deploy/pixel-raid.service)을 설치합니다. DB와 JWT 환경변수는 `/etc/pixel-raid/api.env`에 저장합니다. [배포 스크립트](deploy/release.sh)는 새 릴리스를 시작한 뒤 `/api/ready`를 확인하며, 실패 시 이전 릴리스로 되돌립니다.
- [Nginx 예제](deploy/nginx-api.conf.example)에 API 도메인과 인증서를 지정합니다. EC2의 HTTPS 포트에서 API를 제공하고 앱은 루프백에 바인딩합니다. RDS는 비공개로 두고 MySQL 포트를 EC2 보안 그룹에서만 허용합니다. [AWS EC2–RDS 연결 가이드](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_VPC.Scenarios.html)
- RDS에 직접 연결할 때 `DB_HOST`에 RDS 엔드포인트, `DB_CA_FILE`에 AWS CA 번들 경로를 지정합니다. 서비스 계정에 [예제 SQL](deploy/rds-grants.sql.example)의 권한을 부여하고 마이그레이션은 별도 관리자 계정으로 실행합니다. MySQL 8.0.16~8.0.21에서 공유 읽기 잠금을 쓰려면 해당 DB에 `LOCK TABLES` 권한도 필요합니다. [RDS 인증서](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html), [MySQL 잠금 읽기](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html)
- `deploy/upload-webgl.sh BUILD_DIR s3://BUCKET/RELEASE`로 빌드를 올립니다. 스크립트는 압축된 자산의 `Content-Encoding`과 원본 형식의 `Content-Type`을 설정합니다. CloudFront에서 S3를 읽도록 설정하고 WebGL 페이지의 HTTPS 출처를 `CLIENT_ORIGINS`에 쉼표로 구분해 지정합니다. [CloudFront 비공개 S3 원본 설정](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)
- 운영 점검은 HTTPS `/api/ready`, WebGL 출처에서 API 호출, `journalctl -u pixel-raid` 순으로 진행합니다. RDS 자동 백업을 활성화하고 변경 전 스냅샷을 보관합니다. 별도 RDS 인스턴스로 복원한 뒤 `db:status`, 로그인, 기존 방·보상 조회로 복구를 검증합니다. [RDS 시점 복구](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html)

### 테스트

`npm run test:api`에는 PATH의 `mysqld`, `mysql`, `mysqladmin`이 필요합니다. 테스트 종료 시 삭제되는 MySQL 인스턴스에서 원본 마스터를 넣고 SQL 변경을 적용한 다음, 제한된 권한의 계정으로 HTTP와 저장 함수를 호출합니다. 동시 참가·상자 개봉, 인증과 권한 검증, 전투 결과 재처리, 장착·증강, 실패·재도전, 1-10 완료와 무보상 연습장 전환을 검증합니다.

## Unity 전투 계약

- 맵은 1280×720px이며 Y가 아래로 증가합니다. Unity 어댑터는 이 좌표를 타일과 Y-위 좌표로 변환합니다. `input:move`의 WASD 필드는 `dx`, `dy`이며 기존 HTML은 `x`, `y` 클릭 입력을 사용합니다.
- `game:snapshot.enemies`에는 해골 본체 및 부하의 ID와 `act`, `tele`이 있습니다. `monster:action`은 `enemyId`, `act`, 최초 전조를 보냅니다. 후속 전조는 스냅샷을 따릅니다. 주 몬스터를 잡으면 남은 부하도 종료되고 같은 스테이지의 보상은 한 번만 생성됩니다.
- 일반 스킬 32종의 기본·진화 판정과 해골 10종의 전투 데이터는 Unity 브랜치 `c2373a0`의 `SkillData.cs`, `MonsterData.cs`에서 추출한 `src/unity-rules.json`을 사용합니다. MySQL 모드에서 R은 예약 슬롯입니다. 메모리 연습에서는 이전 탱커 R과 협동기를 사용할 수 있습니다.
- MySQL 모드에서는 A의 `/api/v1`과 B의 `/api/rooms` 및 Socket.IO가 같은 DB와 JWT 비밀값을 사용합니다. 신규 DB에 `db/schema.sql`, 기존 구형 슬롯 DB에 `db/migrate-unity-slots.sql` 적용 후, A 서버의 `sql/001-*.sql`부터 `sql/008-*.sql`까지 아직 적용하지 않은 파일을 번호순으로 실행합니다. `sql/008-unity-stage-combat.sql`은 몬스터 데이터를 저장하며 발행 상태를 변경하지 않습니다.
- MySQL 무기 보상은 `loot:dropped` 후 `loot:pickup { attemptId, rewardId }`로 습득합니다. 개봉은 60px, 습득은 50px 이내이며 무기 직업이 일치해야 합니다. 메모리 모드의 기존 HTML 연습은 자동 지급을 사용합니다.
- A REST의 토큰은 `iss=pixel-raid`, `aud=pixel-raid-client`, 만료 및 고유 세션을 확인합니다. 개발 편의용 기존 JWT는 기존 흐름을 사용합니다.
