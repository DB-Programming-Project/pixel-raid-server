class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function ensure(condition, status, code, message) {
  if (!condition) throw new ApiError(status, code, message);
}

function valid(condition, message = '요청 필드를 확인해 주세요.') {
  ensure(condition, 400, 'INVALID_INPUT', message);
}

function id(value) {
  valid(typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n);
  return value;
}

function uuid(value) {
  valid(typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value),
    '변경 요청에는 UUID 형식의 요청 키가 필요합니다.');
  return value.toLowerCase();
}

export { ApiError, ensure, valid, id, uuid };
