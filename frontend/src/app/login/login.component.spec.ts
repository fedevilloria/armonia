import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { NgModel } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { LoginComponent } from './login.component';

describe('LoginComponent', () => {
  let component: LoginComponent;
  let fixture: ComponentFixture<LoginComponent>;
  let http: HttpTestingController;
  let login: jasmine.Spy<AuthService['login']>;
  let setItem: jasmine.Spy;
  const endpoint = 'http://localhost:3000/auth/login';
  const credential = 'Synthetic-only-123!';

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    login = spyOn(TestBed.inject(AuthService), 'login').and.callThrough();
    setItem = spyOn(Storage.prototype, 'setItem').and.stub();
    fixture = TestBed.createComponent(LoginComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('creates the component', () => expect(component).toBeTruthy());

  it('preserves showing and hiding the credential', () => {
    expect(component.mostrarPassword).toBeFalse();
    component.alternarPassword();
    expect(component.mostrarPassword).toBeTrue();
    component.alternarPassword();
    expect(component.mostrarPassword).toBeFalse();
  });

  for (const email of [
    'cuenta@example.com',
    'cuenta@example.ar',
    'cuenta@example.es',
  ]) {
    it(
      'accepts the standard Angular email and sends the unchanged contract: ' +
        email,
      async () => {
        component.email = email;
        component.password = credential;
        fixture.detectChanges();
        await fixture.whenStable();
        const model = fixture.debugElement
          .query(By.css('#email'))
          .injector.get(NgModel);
        expect(model.errors).toBeNull();
        component.iniciarSesion();
        expect(login).toHaveBeenCalledOnceWith(email, credential);
        const request = http.expectOne(endpoint);
        expect(request.request.method).toBe('POST');
        expect(request.request.body).toEqual({
          correoElectronico: email,
          contrasena: credential,
        });
        request.flush({ access_token: 'synthetic-token' });
        expect(component.cargando).toBeFalse();
        expect(component.mensaje).toBe('Inicio de sesión exitoso');
      },
    );
  }

  it('trims only the email and preserves the credential bytes', () => {
    component.email = '  cuenta@example.ar  ';
    component.password = '  ' + credential + '  ';
    component.iniciarSesion();
    expect(login).toHaveBeenCalledOnceWith(
      'cuenta@example.ar',
      '  ' + credential + '  ',
    );
    const request = http.expectOne(endpoint);
    expect(request.request.body).toEqual({
      correoElectronico: 'cuenta@example.ar',
      contrasena: '  ' + credential + '  ',
    });
    request.flush({ access_token: 'synthetic-token' });
  });

  for (const [label, email, secret] of [
    ['empty email', '', credential],
    ['whitespace email', '   ', credential],
    ['empty credential', 'cuenta@example.com', ''],
    ['both empty', '', ''],
  ]) {
    it('does not send incomplete required fields: ' + label, () => {
      component.email = email;
      component.password = secret;
      component.iniciarSesion();
      expect(login).not.toHaveBeenCalled();
      http.expectNone(endpoint);
      expect(setItem).not.toHaveBeenCalled();
      expect(component.mensaje).toBe('Debe completar todos los campos');
      expect(component.cargando).toBeFalse();
    });
  }

  it('keeps Angular feedback for a clearly invalid email', async () => {
    component.email = 'clearly-invalid';
    fixture.detectChanges();
    await fixture.whenStable();
    const model = fixture.debugElement
      .query(By.css('#email'))
      .injector.get(NgModel);
    model.control.markAsTouched();
    fixture.detectChanges();
    expect(model.errors?.['email']).toBeTrue();
    const screen = fixture.nativeElement as HTMLElement;
    expect(screen.querySelector('.mensaje-error')?.textContent).toContain(
      'Ingresá un email válido',
    );
    expect(login).not.toHaveBeenCalled();
  });

  it('keeps the backend definitive when an invalid email is submitted', () => {
    component.email = 'clearly-invalid';
    component.password = credential;
    component.iniciarSesion();
    http
      .expectOne(endpoint)
      .flush({}, { status: 400, statusText: 'Bad Request' });
    expect(component.mensaje).toBe('Ocurrió un error al iniciar sesión');
    expect(component.cargando).toBeFalse();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('preserves the existing minimum credential length check', () => {
    component.email = 'cuenta@example.com';
    component.password = 'short';
    component.iniciarSesion();
    expect(login).not.toHaveBeenCalled();
    http.expectNone(endpoint);
    expect(component.mensaje).toBe(
      'La contraseña debe tener al menos 6 caracteres',
    );
  });

  for (const [status, statusText, expected] of [
    [401, 'Unauthorized', 'Correo o contraseña incorrectos'],
    [500, 'Internal Server Error', 'Ocurrió un error al iniciar sesión'],
  ] as const) {
    it('preserves the HTTP error message for status ' + status, () => {
      component.email = 'cuenta@example.com';
      component.password = credential;
      component.iniciarSesion();
      http
        .expectOne(endpoint)
        .flush({ detail: 'synthetic-private-marker' }, { status, statusText });
      expect(component.mensaje).toBe(expected);
      expect(component.mensaje).not.toContain('synthetic-private-marker');
      expect(component.cargando).toBeFalse();
      expect(setItem).not.toHaveBeenCalled();
    });
  }

  it('preserves the network error message', () => {
    component.email = 'cuenta@example.com';
    component.password = credential;
    component.iniciarSesion();
    http.expectOne(endpoint).error(new ProgressEvent('network-error'));
    expect(component.mensaje).toBe('No se pudo conectar con el servidor');
    expect(component.cargando).toBeFalse();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('does not duplicate a login while the first result is pending', () => {
    const pending = new Subject<{ access_token: string }>();
    login.and.returnValue(pending.asObservable());
    component.email = 'cuenta@example.com';
    component.password = credential;
    component.iniciarSesion();
    component.iniciarSesion();
    expect(login).toHaveBeenCalledTimes(1);
    expect(component.cargando).toBeTrue();
    pending.next({ access_token: 'synthetic-token' });
    pending.complete();
    expect(component.cargando).toBeFalse();
  });

  it('preserves token-only session storage without persisting the credential', () => {
    component.email = 'cuenta@example.com';
    component.password = credential;
    component.iniciarSesion();
    http.expectOne(endpoint).flush({ access_token: 'synthetic-token' });
    expect(setItem).toHaveBeenCalledOnceWith(
      'armonia_token',
      'synthetic-token',
    );
    expect(setItem.calls.mostRecent().object).toBe(window.sessionStorage);
  });
});
