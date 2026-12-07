import { Component, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-register',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './register.component.html',
  styleUrl: './register.component.scss',
})
export class RegisterComponent implements OnInit {
  ngOnInit(): void {
    try {
      localStorage.removeItem('usuarioArmonia');
    } catch {
      // El aviso sigue disponible si el navegador bloquea el almacenamiento.
    }
  }
}
