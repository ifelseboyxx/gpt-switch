import { PassThrough } from 'node:stream';

export function makeFakeTtyStreams(): {
  readonly stdin: NodeJS.ReadStream;
  readonly stdout: NodeJS.WriteStream;
  readonly input: PassThrough;
  readonly output: PassThrough;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const stdin = Object.assign(input, {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
      return this;
    },
  }) as unknown as NodeJS.ReadStream;
  const stdout = Object.assign(output, {
    isTTY: true,
    columns: 100,
    rows: 30,
  }) as unknown as NodeJS.WriteStream;
  return { stdin, stdout, input, output };
}

export function makeTestJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.sig-test-stub`;
}

export function makeTestChatGptSecret(
  email: string,
  options: {
    readonly accountId?: string;
    readonly planType?: string;
    readonly refreshToken?: string;
  } = {},
): string {
  const accountId = options.accountId ?? `ws-${email.split('@')[0] ?? 'acct'}`;
  const refreshToken = options.refreshToken ?? `rt_test_${accountId}_1234567890abcdef`;
  const authClaim: Record<string, unknown> = { chatgpt_account_id: accountId };
  if (options.planType !== undefined) authClaim.chatgpt_plan_type = options.planType;
  return JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-12-01T10:00:00Z',
    tokens: {
      id_token: makeTestJwt({
        email,
        exp: 1_780_000_000,
        'https://api.openai.com/auth': authClaim,
      }),
      access_token: makeTestJwt({ exp: 1_780_003_600 }),
      refresh_token: refreshToken,
      account_id: accountId,
    },
  });
}

export function makeTestApiKeySecret(apiKey: string = 'sk-proj-testkey0123456789abcd1234'): string {
  return JSON.stringify({
    auth_mode: 'apikey',
    OPENAI_API_KEY: apiKey,
  });
}
