import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, tap } from 'rxjs';

interface LoginResponse {
  access_token: string;
}

interface TokenPayload {
  sub: number;
  rol: string;
  iat?: number;
  exp?: number;
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly apiUrl = 'http://localhost:3000/auth';
  private readonly tokenKey = 'armonia_token';

  constructor(private http: HttpClient) {}

  login(
    correoElectronico: string,
    contrasena: string,
  ): Observable<LoginResponse> {
    return this.http
      .post<LoginResponse>(`${this.apiUrl}/login`, {
        correoElectronico,
        contrasena,
      })
      .pipe(
        tap((respuesta) => {
          sessionStorage.setItem(this.tokenKey, respuesta.access_token);
        }),
      );
  }

  obtenerToken(): string | null {
    return sessionStorage.getItem(this.tokenKey);
  }

  obtenerPayload(): TokenPayload | null {
    const token = this.obtenerToken();

    if (!token) {
      return null;
    }

    try {
      const segments = token.split('.');
      if (segments.length !== 3 || segments.some((segment) => !segment)) {
        return null;
      }
      const encodedPayload = segments[1];
      if (!/^[A-Za-z0-9_-]+$/.test(encodedPayload)) {
        return null;
      }
      const base64 = encodedPayload.replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
      const bytes = Uint8Array.from(atob(padded), (character) =>
        character.charCodeAt(0),
      );
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const payload: unknown = JSON.parse(decoded);
      // Decodificar no verifica la firma ni autoriza acceso a recursos.
      return isTokenPayload(payload) ? payload : null;
    } catch {
      return null;
    }
  }

  obtenerRol(): string | null {
    return this.obtenerPayload()?.rol ?? null;
  }

  obtenerIdUsuario(): number | null {
    return this.obtenerPayload()?.sub ?? null;
  }

  estaAutenticado(): boolean {
    const payload = this.obtenerPayload();

    if (!payload || !payload.exp) {
      return false;
    }

    return payload.exp * 1000 > Date.now();
  }

  cerrarSesion(): void {
    sessionStorage.removeItem(this.tokenKey);
  }
}

function isTokenPayload(payload: unknown): payload is TokenPayload {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload) &&
    'sub' in payload &&
    typeof payload.sub === 'number' &&
    Number.isSafeInteger(payload.sub) &&
    payload.sub > 0 &&
    'rol' in payload &&
    typeof payload.rol === 'string' &&
    payload.rol.trim().length > 0 &&
    (!('iat' in payload) ||
      (typeof payload.iat === 'number' && Number.isFinite(payload.iat))) &&
    (!('exp' in payload) ||
      (typeof payload.exp === 'number' && Number.isFinite(payload.exp)))
  );
}
