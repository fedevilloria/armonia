import { assertEmptyCancellationBody } from './empty-cancellation-body';
describe('Empty cancellation body', () => {
  it.each([undefined, {}])(
    'accepts an absent or empty object body %p',
    (body) => expect(() => assertEmptyCancellationBody(body, {})).not.toThrow(),
  );
  it.each([
    null,
    [],
    [1],
    1,
    'text',
    true,
    { status: 'CANCELLED' },
    { professionalId: 42 },
    { patientId: 25 },
    { therapeuticProcessId: 31 },
    { createdByUserId: 7 },
    { reason: 'x' },
    { nested: {} },
  ])('rejects %p', (body) =>
    expect(() => assertEmptyCancellationBody(body, {})).toThrow(
      'debe estar vacío',
    ),
  );
  it('rejects an unparsed nonempty text payload', () =>
    expect(() =>
      assertEmptyCancellationBody(undefined, { 'content-length': '3' }),
    ).toThrow());
  it('rejects an unparsed chunked payload', () =>
    expect(() =>
      assertEmptyCancellationBody(undefined, {
        'transfer-encoding': 'chunked',
      }),
    ).toThrow());
});
