// Control de acceso de administradores — un fallo de red NO debe tratarse como "no autorizado"
// (si se trata así, el panel cierra la sesión y el barbero tiene que volver a entrar cada vez)
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/firebase', () => ({ db: {} }));

const getDocMock = vi.fn();
const docMock = vi.fn((_db: unknown, col: string, id: string) => ({ col, id }));
vi.mock('firebase/firestore', () => ({
  doc: (...args: [unknown, string, string]) => docMock(...args),
  getDoc: (...args: unknown[]) => getDocMock(...args),
}));

import { checkAdminAuthorization } from '../../src/lib/adminAuth';

const snap = (existe: boolean, data?: Record<string, unknown>) => ({ exists: () => existe, data: () => data });

describe('checkAdminAuthorization', () => {
  beforeEach(() => {
    getDocMock.mockReset();
    docMock.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('admin activo → autorizado, con su nombre', async () => {
    getDocMock.mockResolvedValue(snap(true, { nombre: 'Sebastián', activo: true }));
    const r = await checkAdminAuthorization('Sebas@Correo.com');
    expect(r.authorized).toBe(true);
    expect(r.nombre).toBe('Sebastián');
    expect(r.errorDeVerificacion).toBeUndefined();
    expect(docMock).toHaveBeenCalledWith({}, 'admins', 'sebas@correo.com'); // correo en minúsculas
  });

  it('correo que no está en admins → NO autorizado y sin error de verificación', async () => {
    getDocMock.mockResolvedValue(snap(false));
    const r = await checkAdminAuthorization('otro@correo.com');
    expect(r.authorized).toBe(false);
    expect(r.errorDeVerificacion).toBeUndefined();
  });

  it('admin con activo=false o no booleano → NO autorizado', async () => {
    getDocMock.mockResolvedValue(snap(true, { nombre: 'X', activo: false }));
    expect((await checkAdminAuthorization('a@b.com')).authorized).toBe(false);
    getDocMock.mockResolvedValue(snap(true, { nombre: 'X', activo: 'true' }));
    expect((await checkAdminAuthorization('a@b.com')).authorized).toBe(false);
  });

  it('REGRESIÓN sesión: si Firestore falla (red/timeout) → errorDeVerificacion=true, no solo "no autorizado"', async () => {
    getDocMock.mockRejectedValue(new Error('Failed to get document because the client is offline.'));
    const r = await checkAdminAuthorization('sebas@correo.com');
    expect(r.authorized).toBe(false);
    expect(r.errorDeVerificacion).toBe(true);
  });

  it('sin correo → no autorizado, sin consultar Firestore', async () => {
    expect((await checkAdminAuthorization(null)).authorized).toBe(false);
    expect((await checkAdminAuthorization('')).authorized).toBe(false);
    expect(getDocMock).not.toHaveBeenCalled();
  });
});
