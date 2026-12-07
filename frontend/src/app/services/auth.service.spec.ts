import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { AuthService } from './auth.service';

describe('AuthService', () => {
  let service: AuthService;
  let httpTestingController: HttpTestingController;
  const key = 'armonia_token';
  const encode = (text: string): string =>
    btoa(String.fromCharCode(...new TextEncoder().encode(text)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const rawToken = (json: string): string => `e30.${encode(json)}.signature`;
  const token = (payload: unknown): string => rawToken(JSON.stringify(payload));

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(AuthService);
    httpTestingController = TestBed.inject(HttpTestingController);
    sessionStorage.removeItem(key);
  });

  afterEach(() => {
    httpTestingController.verify();
    sessionStorage.removeItem(key);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('accepts the backend payload and exposes typed helpers', () => {
    const payload = { sub: 7, rol: 'PROFESIONAL', iat: 100, exp: 200 };
    sessionStorage.setItem(key, token(payload));
    expect(service.obtenerPayload()).toEqual(payload);
    expect(service.obtenerIdUsuario()).toBe(7);
    expect(service.obtenerRol()).toBe('PROFESIONAL');
    httpTestingController.expectNone(() => true);
  });

  it('accepts optional timestamps and open role names without normalizing them', () => {
    const payload = { sub: Number.MAX_SAFE_INTEGER, rol: ' ROL_Ñ_😀 ' };
    sessionStorage.setItem(key, token(payload));
    expect(service.obtenerPayload()).toEqual(payload);
    expect(service.obtenerRol()).toBe(payload.rol);
    expect(service.estaAutenticado()).toBeFalse();
  });

  for (const payload of [
    { sub: 1, rol: 'ADMINISTRADOR', iat: 0 },
    { sub: 1, rol: 'ADMINISTRADOR', exp: 200 },
  ]) {
    it(`accepts a payload with only ${'iat' in payload ? 'iat' : 'exp'}`, () => {
      sessionStorage.setItem(key, token(payload));
      expect(service.obtenerPayload()).toEqual(payload);
    });
  }

  for (const [label, value] of [
    ['absent', null],
    ['empty', ''],
    ['one segment', 'abc'],
    ['missing signature', 'e30.e30'],
    ['extra segment', 'e30.e30.signature.extra'],
    ['empty header', '.e30.signature'],
    ['empty payload', 'e30..signature'],
    ['empty signature', 'e30.e30.'],
    ['invalid base64url', 'e30.%%%.signature'],
    ['invalid base64 length', 'e30.A.signature'],
    ['invalid UTF-8', 'e30._w.signature'],
    ['invalid JSON', rawToken('{')],
  ] as const) {
    it(`rejects ${label} without HTTP or removing the token`, () => {
      if (value !== null) sessionStorage.setItem(key, value);
      expect(service.obtenerPayload()).toBeNull();
      expect(service.obtenerIdUsuario()).toBeNull();
      expect(service.obtenerRol()).toBeNull();
      expect(service.estaAutenticado()).toBeFalse();
      expect(sessionStorage.getItem(key)).toBe(value);
      httpTestingController.expectNone(() => true);
    });
  }

  const invalidPayloads: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ['array', []],
    ['string', 'payload'],
    ['boolean', true],
    ['number', 7],
    ['missing sub', { rol: 'PROFESIONAL' }],
    ['zero sub', { sub: 0, rol: 'PROFESIONAL' }],
    ['negative sub', { sub: -1, rol: 'PROFESIONAL' }],
    ['fractional sub', { sub: 1.5, rol: 'PROFESIONAL' }],
    ['unsafe sub', { sub: Number.MAX_SAFE_INTEGER + 1, rol: 'PROFESIONAL' }],
    ['string sub', { sub: '7', rol: 'PROFESIONAL' }],
    ['null sub', { sub: null, rol: 'PROFESIONAL' }],
    ['missing role', { sub: 7 }],
    ['empty role', { sub: 7, rol: '' }],
    ['whitespace role', { sub: 7, rol: ' \t ' }],
    ['numeric role', { sub: 7, rol: 1 }],
    ['null role', { sub: 7, rol: null }],
  ];
  for (const [label, payload] of invalidPayloads) {
    it(`rejects ${label}`, () => {
      sessionStorage.setItem(key, token(payload));
      expect(service.obtenerPayload()).toBeNull();
    });
  }

  for (const field of ['iat', 'exp']) {
    for (const value of ['200', null, true, [], {}]) {
      it(`rejects nonnumeric ${field}: ${JSON.stringify(value)}`, () => {
        sessionStorage.setItem(
          key,
          token({ sub: 7, rol: 'PROFESIONAL', [field]: value }),
        );
        expect(service.obtenerPayload()).toBeNull();
      });
    }
    // NaN/Infinity are not JSON literals; overflow can still decode as Infinity.
    for (const literal of ['NaN', 'Infinity', '1e400', '-1e400']) {
      it(`rejects ${field} represented by ${literal}`, () => {
        sessionStorage.setItem(
          key,
          rawToken(`{"sub":7,"rol":"PROFESIONAL","${field}":${literal}}`),
        );
        expect(service.obtenerPayload()).toBeNull();
      });
    }
  }

  for (const [label, now, expected] of [
    ['before expiry', 199999, true],
    ['at expiry', 200000, false],
    ['after expiry', 200001, false],
  ] as const) {
    it(`reports local expiry ${label} without verifying a signature`, () => {
      spyOn(Date, 'now').and.returnValue(now);
      sessionStorage.setItem(
        key,
        token({ sub: 7, rol: 'PROFESIONAL', exp: 200 }),
      );
      expect(service.estaAutenticado()).toBe(expected);
      httpTestingController.expectNone(() => true);
    });
  }

  it('posts the unchanged login contract and stores only the returned JWT', () => {
    const setItem = spyOn(Storage.prototype, 'setItem').and.callThrough();
    service
      .login('cuenta@example.ar', 'synthetic-password')
      .subscribe((reply) => {
        expect(reply).toEqual({ access_token: 'synthetic-token' });
      });
    const request = httpTestingController.expectOne(
      'http://localhost:3000/auth/login',
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      correoElectronico: 'cuenta@example.ar',
      contrasena: 'synthetic-password',
    });
    expect(sessionStorage.getItem(key)).toBeNull();
    request.flush({ access_token: 'synthetic-token' });
    expect(service.obtenerToken()).toBe('synthetic-token');
    expect(setItem).toHaveBeenCalledOnceWith(key, 'synthetic-token');
  });

  it('does not replace the token when login fails', () => {
    sessionStorage.setItem(key, 'previous-token');
    service.login('cuenta@example.ar', 'synthetic-password').subscribe({
      next: () => fail('Login should fail'),
      error: () => expect(service.obtenerToken()).toBe('previous-token'),
    });
    httpTestingController
      .expectOne('http://localhost:3000/auth/login')
      .flush(
        { message: 'Credenciales inválidas' },
        { status: 401, statusText: 'Unauthorized' },
      );
  });

  it('logout removes only the existing JWT key', () => {
    sessionStorage.setItem(key, 'synthetic-token');
    const removeItem = spyOn(Storage.prototype, 'removeItem').and.callThrough();
    service.cerrarSesion();
    expect(removeItem).toHaveBeenCalledOnceWith(key);
    expect(service.obtenerToken()).toBeNull();
  });
});
