/** El token sigue guardado, pero hace falta la huella para leerlo y no se ha puesto. */
export class SesionBloqueada extends Error {
  constructor() {
    super('Sesión bloqueada');
  }
}
