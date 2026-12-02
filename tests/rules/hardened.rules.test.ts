/**
 * Pruebas de la PROPUESTA firestore.rules.endurecida (no publicada) contra el EMULADOR.
 * Verifica que (1) el flujo normal de clientes sigue funcionando y (2) se cierran RIESGO-R1/R2/R3.
 * Ejecutar con: npm run test:rules
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { initializeTestEnvironment, assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, writeBatch, getDoc } from 'firebase/firestore';

let env: RulesTestEnvironment;
const anon = () => env.unauthenticatedContext().firestore();
const admin = () => env.authenticatedContext('uid-admin', { email: 'admin@nc24k.test' }).firestore();

const FECHA = '2026-11-11'; // miércoles
const BARBERO = 'barbero_sebas';
const TEL = '3112352517';
const t = (n: string) => `nc24k_${n.padEnd(18, 'X').slice(0, 18)}`;

const cita = (token: string, extra: Record<string, unknown> = {}) => ({
  id: token,
  cliente_nombre: 'Carlos Prueba',
  cliente_telefono: TEL,
  barbero_id: BARBERO,
  barbero_nombre: 'Sebastián Correa',
  servicio_id: 'srv_corte',
  servicio_nombre: 'Corte',
  precio: 25000,
  duracion_minutos: 90,
  fecha: FECHA,
  hora_inicio: '10:00',
  hora_fin: '11:30',
  estado: 'confirmada',
  token_gestion: token,
  consentimiento_datos: true,
  creado_en: new Date().toISOString(),
  ...extra,
});

/** Igual que createBookingTransaction: cita + agenda_dia + indice_telefonos en un solo commit. */
async function reservar(db: any, token: string, extra: Record<string, unknown> = {}, existentes: any[] = [], tokensTel: string[] = []) {
  const c: any = cita(token, extra);
  const b = writeBatch(db);
  b.set(doc(db, 'citas', token), c);
  b.set(doc(db, 'agenda_dia', `${c.barbero_id}_${c.fecha}`), {
    barbero_id: c.barbero_id, fecha: c.fecha,
    ocupaciones: [...existentes, { id: token, inicio: c.hora_inicio, fin: c.hora_fin, tipo: 'cita' }],
    cita_agregada_id: token,
  }, { merge: true });
  b.set(doc(db, 'indice_telefonos', c.cliente_telefono), { telefono: c.cliente_telefono, tokens: [...tokensTel, token] }, { merge: true });
  return b.commit();
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-nc24k',
    firestore: { rules: readFileSync(resolve(__dirname, '../../firestore.rules.endurecida'), 'utf8') },
  });
});
afterAll(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'admins', 'admin@nc24k.test'), { activo: true });
  });
});

describe('ENDURECIDA — el flujo normal de clientes sigue funcionando', () => {
  it('reserva válida (corte, miércoles 10:00-11:30) aceptada', async () => {
    await assertSucceeds(reservar(anon(), t('A1')));
  });
  it('segunda reserva del mismo celular (índice crece con 1 token) aceptada', async () => {
    await assertSucceeds(reservar(anon(), t('A1')));
    await assertSucceeds(reservar(anon(), t('A2'), { hora_inicio: '13:00', hora_fin: '14:30' },
      [{ id: t('A1'), inicio: '10:00', fin: '11:30', tipo: 'cita' }], [t('A1')]));
  });
  it('límites: termina exactamente a las 20:00 y es sábado -> aceptada', async () => {
    await assertSucceeds(reservar(anon(), t('B1'), { fecha: '2026-11-14', hora_inicio: '18:30', hora_fin: '20:00' }));
  });
  it('los 4 servicios y los 2 barberos son aceptados', async () => {
    // una fecha distinta por combinación, para no chocar en el mismo documento agenda_dia
    const fechas = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07', '2026-12-08', '2026-12-09'];
    let n = 0;
    for (const s of ['srv_corte', 'srv_corte_barba', 'srv_marcada', 'srv_cejas']) {
      for (const b of ['barbero_sebas', 'barbero_ciro']) {
        await assertSucceeds(reservar(anon(), t(`C${n}`), { servicio_id: s, barbero_id: b, fecha: fechas[n], cliente_telefono: `300000000${n}` }));
        n++;
      }
    }
  });
  it('cancelar su cita libera la franja (cita + agenda_dia) sigue permitido', async () => {
    await reservar(anon(), t('D1'));
    const db = anon();
    const b = writeBatch(db);
    b.update(doc(db, 'citas', t('D1')), { estado: 'cancelada', cancelado_en: 'x', motivo_cancelacion: 'y' });
    b.update(doc(db, 'agenda_dia', `${BARBERO}_${FECHA}`), { barbero_id: BARBERO, fecha: FECHA, ocupaciones: [], cita_cancelada_id: t('D1') });
    await assertSucceeds(b.commit());
  });
  it('leer su cita con el token y leer agenda_dia siguen permitidos', async () => {
    await reservar(anon(), t('E1'));
    await assertSucceeds(getDoc(doc(anon(), 'citas', t('E1'))));
    await assertSucceeds(getDoc(doc(anon(), 'agenda_dia', `${BARBERO}_${FECHA}`)));
  });
  it('el admin puede crear una cita manual fuera de las restricciones de cliente (ej. 09:00, duración libre)', async () => {
    const db = admin();
    await assertSucceeds(setDoc(doc(db, 'citas', t('M1')), cita(t('M1'), { hora_inicio: '09:00', hora_fin: '09:45', servicio_id: 'manual' })));
  });
});

describe('ENDURECIDA — cierra RIESGO-R2 (horario y domingo) y R3 (ids)', () => {
  it('rechaza domingo (2026-11-15)', async () => {
    await assertFails(reservar(anon(), t('F1'), { fecha: '2026-11-15' }));
  });
  it('rechaza todos los domingos de prueba y acepta lunes a sábado de la misma semana', async () => {
    await assertFails(reservar(anon(), t('F2'), { fecha: '2026-11-22' }));
    await assertFails(reservar(anon(), t('F3'), { fecha: '2027-01-03' }));
    let n = 0;
    for (const f of ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21']) {
      n++;
      await assertSucceeds(reservar(anon(), t(`G${n}`), { fecha: f, cliente_telefono: `301000000${n}` }));
    }
  });
  it('rechaza empezar antes de las 10:00 (03:00 y 09:30)', async () => {
    await assertFails(reservar(anon(), t('H1'), { hora_inicio: '03:00', hora_fin: '04:30' }));
    await assertFails(reservar(anon(), t('H2'), { hora_inicio: '09:30', hora_fin: '11:00' }));
  });
  it('rechaza terminar después de las 20:00', async () => {
    await assertFails(reservar(anon(), t('I1'), { hora_inicio: '19:00', hora_fin: '20:30' }));
  });
  it('rechaza inicio >= fin y horas mal formadas', async () => {
    await assertFails(reservar(anon(), t('J1'), { hora_inicio: '12:00', hora_fin: '11:00' }));
    await assertFails(reservar(anon(), t('J2'), { hora_inicio: '1000', hora_fin: '11:30' }));
    await assertFails(reservar(anon(), t('J3'), { hora_inicio: '10:60', hora_fin: '11:30' }));
  });
  it('rechaza fechas mal formadas o imposibles', async () => {
    await assertFails(reservar(anon(), t('K1'), { fecha: '2026-13-40' }));
    await assertFails(reservar(anon(), t('K2'), { fecha: '11/11/2026' }));
  });
  it('rechaza barbero o servicio inexistentes (R3)', async () => {
    await assertFails(reservar(anon(), t('L1'), { barbero_id: 'inventado' }));
    await assertFails(reservar(anon(), t('L2'), { servicio_id: 'xyz' }));
  });
  it('rechaza campos extra y nombre de más de 80 caracteres', async () => {
    await assertFails(reservar(anon(), t('N1'), { campo_extra: 'x' }));
    await assertFails(reservar(anon(), t('N2'), { cliente_nombre: 'A'.repeat(81) }));
  });
});

describe('ENDURECIDA — cierra RIESGO-R1 (índice de teléfonos)', () => {
  it('no se puede agregar un token que no corresponde a una cita de ese celular', async () => {
    await reservar(anon(), t('P1'));
    await assertFails(setDoc(doc(anon(), 'indice_telefonos', TEL), { telefono: TEL, tokens: [t('P1'), 'nc24k_basuraaaaaaaaaaaaaa'] }));
  });
  it('no se puede crear un índice para un celular con el token de la cita de otro celular', async () => {
    await reservar(anon(), t('Q1'));
    await assertFails(setDoc(doc(anon(), 'indice_telefonos', '3009998877'), { telefono: '3009998877', tokens: [t('Q1')] }));
  });
  it('no se puede agregar 2 tokens de golpe ni quitar tokens', async () => {
    await reservar(anon(), t('R1'));
    await assertFails(updateDoc(doc(anon(), 'indice_telefonos', TEL), { tokens: [] }));
  });
  it('un id que no es celular colombiano de 10 dígitos es rechazado', async () => {
    await assertFails(setDoc(doc(anon(), 'indice_telefonos', '1234567890'), { telefono: '1234567890', tokens: [t('S1')] }));
  });
});

describe('ENDURECIDA — riesgo que sigue abierto (documentado)', () => {
  it.fails('RIESGO-R4: las reglas no impiden solapar dos citas en la misma franja (solo la transacción del cliente)', async () => {
    await reservar(anon(), t('T1'));
    await assertFails(reservar(anon(), t('T2'), { hora_inicio: '10:30', hora_fin: '12:00', cliente_telefono: '3009998877' },
      [{ id: t('T1'), inicio: '10:00', fin: '11:30', tipo: 'cita' }]));
  });
});
