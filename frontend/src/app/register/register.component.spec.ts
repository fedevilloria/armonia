import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RegisterComponent } from './register.component';

@Component({ standalone: true, template: '' })
class LoginDestinationComponent {}

describe('RegisterComponent informational screen', () => {
  let fixture: ComponentFixture<RegisterComponent>;
  let removeItem: jasmine.Spy;
  let setItem: jasmine.Spy;
  let getItem: jasmine.Spy;
  let clear: jasmine.Spy;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RegisterComponent],
      providers: [
        provideRouter([
          { path: 'login', component: LoginDestinationComponent },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
    removeItem = spyOn(Storage.prototype, 'removeItem').and.stub();
    setItem = spyOn(Storage.prototype, 'setItem').and.stub();
    getItem = spyOn(Storage.prototype, 'getItem').and.stub();
    clear = spyOn(Storage.prototype, 'clear').and.stub();
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  function render(): HTMLElement {
    fixture = TestBed.createComponent(RegisterComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('explains that account creation requires an authorized administrator', () => {
    const screen = render();
    expect(screen.querySelector('[role="status"]')?.textContent).toContain(
      'administrador autorizado',
    );
  });

  it('links to the existing login route', () => {
    const link = render().querySelector('a');
    expect(link?.getAttribute('href')).toBe('/login');
    expect(link?.textContent).toContain('Volver al inicio');
  });

  it('navigates to login when the link is clicked', async () => {
    const link = render().querySelector('a');
    link?.click();
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
  });

  it('does not collect personal details or credentials', () => {
    const screen = render();
    expect(screen.querySelector('form')).toBeNull();
    expect(screen.querySelector('input')).toBeNull();
    expect(screen.querySelector('input[type="password"]')).toBeNull();
  });

  it('does not announce successful registration', () => {
    const screen = render();
    expect(screen.querySelector('.success-card')).toBeNull();
    expect(screen.textContent).not.toContain('registrado con');
    expect(screen.textContent).not.toContain('creada correctamente');
  });

  it('does not issue HTTP requests', () => {
    render();
    expect(TestBed.inject(HttpTestingController).match(() => true)).toEqual([]);
  });

  it('does not read, write or clear stored data', () => {
    render();
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it('removes only the simulated legacy account and preserves other keys', () => {
    const stored = new Map([
      ['usuarioArmonia', 'synthetic-legacy-marker'],
      ['unrelated-key', 'synthetic-unrelated-marker'],
    ]);
    removeItem.and.callFake((key: string) => stored.delete(key));
    render();
    expect(removeItem.calls.allArgs()).toEqual([['usuarioArmonia']]);
    expect(stored.has('usuarioArmonia')).toBeFalse();
    expect(stored.get('unrelated-key')).toBe('synthetic-unrelated-marker');
  });

  it('works when the legacy key is already absent', () => {
    const stored = new Map<string, string>();
    removeItem.and.callFake((key: string) => stored.delete(key));
    expect(() => render()).not.toThrow();
    expect(removeItem).toHaveBeenCalledOnceWith('usuarioArmonia');
    expect(stored.size).toBe(0);
  });

  it('never invokes sessionStorage cleanup', () => {
    const local = window.localStorage;
    render();
    expect(removeItem).toHaveBeenCalledOnceWith('usuarioArmonia');
    expect(removeItem.calls.mostRecent().object).toBe(local);
  });

  it('still renders if removing the legacy key is denied', () => {
    removeItem.and.throwError('synthetic storage access denied');
    let screen: HTMLElement | undefined;
    expect(() => {
      screen = render();
    }).not.toThrow();
    expect(screen?.textContent).toContain('administrador autorizado');
  });

  it('still renders without accessing content if localStorage is unavailable', () => {
    spyOnProperty(window, 'localStorage', 'get').and.throwError(
      'synthetic storage unavailable',
    );
    let screen: HTMLElement | undefined;
    expect(() => {
      screen = render();
    }).not.toThrow();
    expect(screen?.textContent).toContain('administrador autorizado');
    expect(removeItem).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });
});
