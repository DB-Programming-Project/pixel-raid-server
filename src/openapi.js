const schemaRef = name => ({ $ref: `#/components/schemas/${name}` });
const parameterRef = name => ({ $ref: `#/components/parameters/${name}` });
const json = schema => ({ content: { 'application/json': { schema } } });
const requestBody = (schema, required = true) => ({ required, ...json(schema) });
const response = (description, schema) => ({ description, ...json(schema) });

function object(properties, required = Object.keys(properties)) {
  return { type: 'object', additionalProperties: false, required, properties };
}

const errorDescriptions = {
  400: '요청 필드, 경로 ID 또는 요청 키 형식 오류',
  401: '로그인 정보 또는 인증 토큰 오류',
  403: '참가자 또는 소유자 권한 부족',
  404: '대상을 찾을 수 없음',
  409: '현재 상태, 중복 요청 또는 데이터 충돌',
  429: '인증 요청 제한 초과',
  500: '서버 내부 오류',
};

function errors(...statuses) {
  return Object.fromEntries([...statuses, 500].map(status =>
    [status, response(errorDescriptions[status], schemaRef('ApiError'))]));
}

const id = schemaRef('Id');
const version = { type: 'string', pattern: '^[0-9]+$', example: '2' };
const classId = { type: 'integer', nullable: true, example: null };
const slot = { type: 'string', enum: ['Q', 'E', 'C', null], nullable: true, example: 'Q' };
const stageId = { type: 'integer', minimum: 1, maximum: 250, example: 1 };
const roomCode = { type: 'string', pattern: '^[A-Za-z0-9]{6,12}$', example: 'AB12CD' };
const level = { type: 'integer', minimum: 1, maximum: 26, example: 1 };
const dateTime = { type: 'string', format: 'date-time' };
const credentialFields = {
  loginId: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,40}$', example: 'raid_player' },
  password: { type: 'string', format: 'password', minLength: 1, maxLength: 128, description: 'UTF-8 128바이트 이하' },
};
const nickname = { type: 'string', minLength: 1, maxLength: 32, example: '모험가' };
const emptyBody = requestBody({ type: 'object', additionalProperties: false, example: {} }, false);
const runId = parameterRef('RunId');
const idempotencyKey = parameterRef('IdempotencyKey');

const pathId = (name, description) => ({ name, description, in: 'path', required: true, schema: id });

// REST 클라이언트에 공개하는 계약. 내부 게임 저장 함수는 src/services에 있다.
export default {
  openapi: '3.0.3',
  info: {
    title: 'Pixel Raid API',
    version: '1.1.0',
    description: '서버 개발 A의 MVP REST API 11개입니다. BIGINT ID와 버전은 문자열로 전달합니다.',
  },
  servers: [{ url: '/api/v1' }],
  security: [{ bearerAuth: [] }],
  tags: [{ name: '인증' }, { name: '레이드 방' }, { name: '보상과 성장' }, { name: '랭킹' }],
  paths: {
    '/auth/register': {
      post: {
        tags: ['인증'],
        summary: '회원가입',
        operationId: 'register',
        security: [],
        requestBody: requestBody(object({
          ...credentialFields,
          password: { ...credentialFields.password, minLength: 8 },
          nickname,
        })),
        responses: {
          201: response('회원가입 완료', object({ userId: id })),
          ...errors(400, 409, 429),
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['인증'],
        summary: '로그인',
        operationId: 'login',
        security: [],
        requestBody: requestBody(object(credentialFields)),
        responses: {
          200: response('JWT 발급', object({
            userId: id,
            accessToken: { type: 'string', description: 'REST Bearer 및 Socket.IO auth.token에 전달할 JWT. 숫자로 안전하게 표현 가능한 ID에는 게임용 userId와 nickname도 포함합니다.' },
            expiresAt: dateTime,
          })),
          ...errors(400, 401, 429),
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['인증'],
        summary: '현재 인증 세션 폐기',
        operationId: 'logout',
        requestBody: emptyBody,
        responses: { 200: response('로그아웃 완료', object({ revoked: { type: 'boolean', example: true } })), ...errors(400, 401) },
      },
    },
    '/me': {
      get: {
        tags: ['인증'],
        summary: '내 계정 조회',
        operationId: 'getMe',
        responses: { 200: response('내 계정', object({ userId: id, nickname })), ...errors(401) },
      },
    },
    '/runs': {
      post: {
        tags: ['레이드 방'],
        summary: '방 만들기',
        operationId: 'createRun',
        parameters: [idempotencyKey],
        requestBody: emptyBody,
        responses: {
          201: response('방 생성 및 방장 등록', object({
            runId: id, roomCode, playerId: id, status: { type: 'string', enum: ['LOBBY'] }, version,
          })),
          ...errors(400, 401, 409),
        },
      },
    },
    '/runs/join': {
      post: {
        tags: ['레이드 방'],
        summary: '방 코드로 참가',
        operationId: 'joinRun',
        parameters: [idempotencyKey],
        requestBody: requestBody(object({ roomCode })),
        responses: {
          200: response('참가 정보', object({
            runId: id, playerId: id, seatNo: { type: 'integer', minimum: 1, maximum: 4 }, classId, level, version,
          })),
          ...errors(400, 401, 404, 409),
        },
      },
    },
    '/runs/{runId}': {
      get: {
        tags: ['레이드 방'],
        summary: '참가 중인 방 조회',
        operationId: 'getRun',
        parameters: [runId],
        responses: { 200: response('방과 참가자 상태', schemaRef('Run')), ...errors(400, 401, 403, 404) },
      },
    },
    '/runs/{runId}/rewards/{rewardId}/open': {
      post: {
        tags: ['보상과 성장'],
        summary: '보상 상자 열기',
        operationId: 'openReward',
        parameters: [runId, pathId('rewardId', '보상 ID'), idempotencyKey],
        requestBody: emptyBody,
        responses: {
          200: response('직업 지급 또는 무기 드랍 상태', object({
            rewardId: id,
            kind: { type: 'string', enum: ['CLASS', 'ITEM'] },
            status: { type: 'string', enum: ['CLAIMED', 'DROPPED', 'SKIPPED'] },
            recipientId: { type: 'string', nullable: true },
            rarity: { type: 'string', enum: ['COMMON', 'RARE', 'EPIC', 'LEGENDARY', null], nullable: true },
            weaponClassId: classId,
            classId,
            itemId: { type: 'integer', nullable: true },
            inventoryId: { type: 'string', nullable: true },
            version,
          })),
          ...errors(400, 401, 403, 404, 409),
        },
      },
    },
    '/runs/{runId}/inventory/{inventoryId}/equip': {
      post: {
        tags: ['보상과 성장'],
        summary: '보유 장비 장착',
        operationId: 'equipItem',
        parameters: [runId, pathId('inventoryId', '인벤토리 ID'), idempotencyKey],
        requestBody: emptyBody,
        responses: {
          200: response('장착 상태', object({ inventoryId: id, isEquipped: { type: 'boolean', example: true }, version })),
          ...errors(400, 401, 403, 404, 409),
        },
      },
    },
    '/runs/{runId}/augments/{offerId}/select': {
      post: {
        tags: ['보상과 성장'],
        summary: '개인 증강 선택',
        description: '일반 스킬은 빈 Q, E, C 순서로 배치합니다. 궁극기 R은 지급 시점 확정까지 비워 둡니다. 일반 슬롯이 모두 차면 교체할 슬롯을 지정합니다. 강화와 진화는 슬롯을 생략하거나 null을 전달합니다.',
        operationId: 'selectAugment',
        parameters: [runId, pathId('offerId', '증강 제안 ID'), idempotencyKey],
        requestBody: requestBody(object({ optionId: id, slot }, ['optionId'])),
        responses: {
          200: response('획득한 스킬 상태', object({
            offerId: id, optionId: id, skillId: { type: 'integer' }, skillLevel: { type: 'integer', minimum: 1 },
            slot, isEvolved: { type: 'boolean' }, version,
          })),
          ...errors(400, 401, 403, 404, 409),
        },
      },
    },
    '/rankings': {
      get: {
        tags: ['랭킹'],
        summary: '레이드 랭킹 조회',
        operationId: 'getRankings',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000000, default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        ],
        responses: { 200: response('랭킹 목록과 페이지 정보', schemaRef('Rankings')), ...errors(400, 401) },
      },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    parameters: {
      RunId: pathId('runId', '레이드 방 ID'),
      IdempotencyKey: {
        name: 'Idempotency-Key',
        in: 'header',
        description: '새 요청에는 새 UUID를 만들고, 동일 요청을 다시 시도할 때 기존 UUID를 사용합니다.',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
    },
    schemas: {
      Id: { type: 'string', pattern: '^[1-9][0-9]{0,19}$', example: '1001', description: 'MySQL BIGINT UNSIGNED 식별자' },
      ApiError: object({
        error: object({
          code: { type: 'string', example: 'INVALID_INPUT' },
          message: { type: 'string', example: '요청 필드를 확인해 주세요.' },
          details: { type: 'object', example: {} },
        }),
      }),
      Run: object({
        runId: id, hostUserId: id, roomCode,
        status: { type: 'string', enum: ['LOBBY', 'READY', 'COMBAT', 'REWARD', 'FAILED', 'COMPLETED', 'ABANDONED'] },
        mode: { type: 'string', enum: ['CAMPAIGN', 'PRACTICE'] },
        currentStageId: stageId,
        tier: { type: 'integer', minimum: 1, maximum: 25 },
        stageNo: { type: 'integer', minimum: 1, maximum: 10 },
        version,
        players: {
          type: 'array',
          maxItems: 4,
          items: object({
            id, userId: id, seatNo: { type: 'integer', minimum: 1, maximum: 4 },
            classId, level, isReady: { type: 'boolean' },
          }),
        },
      }),
      Rankings: object({
        entries: {
          type: 'array',
          items: object({
            rank: { type: 'integer', minimum: 1 },
            runId: id,
            status: { type: 'string', enum: ['COMPLETED', 'FAILED'] },
            highestClearedStageId: { ...stageId, minimum: 0 },
            endedAt: dateTime,
          }),
        },
        pagination: object({
          page: { type: 'integer', minimum: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          total: { type: 'integer', minimum: 0 },
        }),
      }),
    },
  },
};
