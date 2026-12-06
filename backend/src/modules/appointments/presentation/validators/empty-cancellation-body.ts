import { BadRequestException } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';

export function assertEmptyCancellationBody(
  body: unknown,
  headers: IncomingHttpHeaders,
): void {
  if (
    body === undefined &&
    (headers['content-length'] === undefined ||
      headers['content-length'] === '0') &&
    headers['transfer-encoding'] === undefined
  )
    return;
  if (
    body !== null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    (Object.getPrototypeOf(body) === Object.prototype ||
      Object.getPrototypeOf(body) === null) &&
    Object.keys(body).length === 0
  )
    return;
  throw new BadRequestException('El cuerpo de la cancelación debe estar vacío');
}
