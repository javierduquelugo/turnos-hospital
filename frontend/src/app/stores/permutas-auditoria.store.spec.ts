import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { PermutaItem } from '../models';
import { TurnosApiService } from '../turnos-api.service';
import { CatalogosSsoStore } from './catalogos-sso.store';
import { CuadranteStore } from './cuadrante.store';
import { NotificacionStore } from './notificacion.store';
import { PermutasAuditoriaStore } from './permutas-auditoria.store';

describe('PermutasAuditoriaStore', () => {
  let store: PermutasAuditoriaStore;
  let catalogos: CatalogosSsoStore;
  let cuadrante: CuadranteStore;
  let notificacion: NotificacionStore;
  let apiSpy: jasmine.SpyObj<TurnosApiService>;

  const makePermuta = (overrides: Partial<PermutaItem> = {}): PermutaItem => ({
    id: 'perm-1',
    fechaSolicitud: '2026-11-10',
    solicitanteId: 'emp-1',
    solicitanteNombre: 'Ana',
    receptorId: 'emp-2',
    receptorNombre: 'Luis',
    categoria: 'Enfermero(a) Jefe',
    servicioId: 'srv-urg',
    anio: 2026,
    mes: 11,
    diaOrigen: 5,
    turnoOrigen: 'M8',
    diaDestino: 5,
    turnoDestino: 'N12',
    estado: 'PENDIENTE_PAR',
    validacionReglas: 'OK',
    ...overrides,
  });

  beforeEach(() => {
    apiSpy = jasmine.createSpyObj<TurnosApiService>('TurnosApiService', [
      'getPermutas',
      'crearPermuta',
      'aceptarPermutaPar',
      'rechazarPermutaPar',
      'aprobarPermuta',
      'rechazarPermuta',
      'obtenerAuditorias',
    ]);
    apiSpy.getPermutas.and.returnValue(of([]));
    apiSpy.obtenerAuditorias.and.returnValue(of([]));

    TestBed.configureTestingModule({
      providers: [{ provide: TurnosApiService, useValue: apiSpy }],
    });

    catalogos = TestBed.inject(CatalogosSsoStore);
    cuadrante = TestBed.inject(CuadranteStore);
    notificacion = TestBed.inject(NotificacionStore);
    store = TestBed.inject(PermutasAuditoriaStore);

    catalogos.aplicarServiciosDesdeDb([
      { id: 'srv-urg', codigo: 'URG', nombre: 'Urgencias', tipoAsistencia: 'URGENCIAS', reqDia: 1, reqNoche: 1 },
      { id: 'srv-uci', codigo: 'UCI', nombre: 'UCI', tipoAsistencia: 'CUIDADOS_INTENSIVOS', reqDia: 1, reqNoche: 1 },
    ]);
    catalogos.aplicarEmpleadosDesdeDb([
      { id: 'emp-1', documento: '101', nombre: 'Ana', categoria: { nombre: 'Enfermero(a) Jefe' }, servicioBaseId: 'srv-urg' },
      { id: 'emp-2', documento: '102', nombre: 'Luis', categoria: { nombre: 'Enfermero(a) Jefe' }, servicioBaseId: 'srv-urg' },
      { id: 'emp-3', documento: '103', nombre: 'Dr. Perez', categoria: { nombre: 'Médico General' }, servicioBaseId: 'srv-urg' },
    ]);
  });

  it('no muta listaPermutas en error al aceptar/rechazar y sincroniza desde backend; si tiene exito actualiza estado', () => {
    const inicial = [makePermuta()];
    store.listaPermutas.set(inicial);
    apiSpy.getPermutas.and.returnValue(of(inicial));

    apiSpy.aceptarPermutaPar.and.returnValue(throwError(() => ({ error: { message: 'Conflicto HTTP 409' } })));
    store.aceptarPropuestaPar('perm-1');
    expect(store.listaPermutas()[0].estado).toBe('PENDIENTE_PAR');
    expect(notificacion.mensajeToast()).toContain('Conflicto HTTP 409');
    expect(apiSpy.getPermutas).toHaveBeenCalledTimes(1);

    apiSpy.rechazarPermutaPar.and.returnValue(throwError(() => ({ error: { message: 'Fallo rechazo par' } })));
    store.rechazarPropuestaPar({ id: 'perm-1', motivo: 'No puedo' });
    expect(store.listaPermutas()[0].estado).toBe('PENDIENTE_PAR');
    expect(apiSpy.getPermutas).toHaveBeenCalledTimes(2);

    // Sin permiso TurnosCuadranteEditar (COLABORADOR), rechazarPermuta/aprobarPermuta no invocan API
    store.rechazarPermuta('perm-1');
    expect(apiSpy.rechazarPermuta).not.toHaveBeenCalled();

    // Activamos sesion con TurnosCuadranteEditar para acciones de supervision
    catalogos.establecerSesionBasicaSso({
      documento: '101',
      empleadoId: 'emp-1',
      nombre: 'Ana Coord',
      categoria: 'Enfermero(a) Jefe',
      rol: 'COORDINADOR',
      permisos: ['TurnosCuadranteEditar'],
      servicioBaseId: 'srv-urg',
      servicioBaseNombre: 'Urgencias',
      serviciosPermitidosIds: ['srv-urg'],
    });

    apiSpy.rechazarPermuta.and.returnValue(throwError(() => ({ error: { message: 'Fallo rechazo sup' } })));
    store.rechazarPermuta('perm-1');
    expect(store.listaPermutas()[0].estado).toBe('PENDIENTE_PAR');
    expect(apiSpy.getPermutas).toHaveBeenCalledTimes(3);

    // Flujo exitoso aceptarPar -> aprobarPermuta con actualizacion del cuadrante
    apiSpy.aceptarPermutaPar.and.returnValue(of({ ok: true }));
    store.aceptarPropuestaPar('perm-1');
    expect(store.listaPermutas()[0].estado).toBe('PENDIENTE_SUPERVISOR');

    cuadrante.asignacionesPorPeriodo.set({
      '2026-11': {
        'emp-1': { 5: { codigo: 'M8', previsto: 'M8', servicioEjecutorId: 'srv-urg' } },
        'emp-2': { 5: { codigo: 'N12', previsto: 'N12', servicioEjecutorId: 'srv-urg' } },
      },
    });
    apiSpy.aprobarPermuta.and.returnValue(
      of({
        cambiosAplicados: [
          { empleadoId: 'emp-1', anio: 2026, mes: 11, dia: 5, codigo: 'N12' },
          { empleadoId: 'emp-2', anio: 2026, mes: 11, dia: 5, codigo: 'M8' },
        ],
      })
    );

    store.aprobarPermuta('perm-1');
    expect(store.listaPermutas()[0].estado).toBe('APROBADA');
    expect(cuadrante.asignacionesPorPeriodo()['2026-11']['emp-1'][5].codigo).toBe('N12');
    expect(cuadrante.asignacionesPorPeriodo()['2026-11']['emp-2'][5].codigo).toBe('M8');
    expect(apiSpy.obtenerAuditorias).toHaveBeenCalled();
  });

  it('valida RN-05 mismo cargo, bloqueo novedades FAM/VAC y empalme del dia 1 con contexto explicito', () => {
    const resCargo = store.validarReglasPermuta('emp-1', 'emp-3', 5, 'M8', 'T8');
    expect(resCargo.valida).toBeFalse();
    expect(resCargo.motivo).toContain('RN-05');

    const resFam = store.validarReglasPermuta('emp-1', 'emp-2', 5, 'FAM', 'M8');
    expect(resFam.valida).toBeFalse();

    const resIguales = store.validarReglasPermuta('emp-1', 'emp-2', 5, 'M8', 'M8');
    expect(resIguales.valida).toBeFalse();

    // Contexto explicito en Diciembre 2026: emp-1 cerro Nov 30 en G24 -> bloquea recibir M8 el 1-dic
    cuadrante.asignacionesPorPeriodo.set({
      '2026-11': {
        'emp-1': { 30: { codigo: 'G24', servicioEjecutorId: 'srv-urg' } },
      },
    });
    const resDia1 = store.validarReglasPermuta('emp-1', 'emp-2', 1, 'S', 'M8', {
      anio: 2026,
      mes: 12,
      matriz: {
        'emp-1': { 1: { codigo: 'S' } },
        'emp-2': { 1: { codigo: 'M8' } },
      },
      totalDias: 31,
    });
    expect(resDia1.valida).toBeFalse();
    expect(resDia1.motivo).toContain('G24');

    // Caso valido en contexto explicito
    const resValida = store.validarReglasPermuta('emp-1', 'emp-2', 10, 'M8', 'T8', {
      anio: 2026,
      mes: 12,
      matriz: {
        'emp-1': { 10: { codigo: 'M8' } },
        'emp-2': { 10: { codigo: 'T8' } },
      },
      totalDias: 31,
    });
    expect(resValida.valida).toBeTrue();
  });

  it('filtra notificacionesSolicitudesCount y permutasVisiblesDashboard segun rol RBAC', () => {
    store.listaPermutas.set([
      makePermuta({ id: 'p1', estado: 'PENDIENTE_PAR', solicitanteId: 'emp-1', receptorId: 'emp-2', servicioId: 'srv-urg' }),
      makePermuta({ id: 'p2', estado: 'PENDIENTE_SUPERVISOR', solicitanteId: 'emp-1', receptorId: 'emp-3', servicioId: 'srv-urg' }),
      makePermuta({ id: 'p3', estado: 'PENDIENTE_SUPERVISOR', solicitanteId: 'emp-4', receptorId: 'emp-5', servicioId: 'srv-uci' }),
    ]);

    catalogos.establecerSesionBasicaSso({
      empleadoId: 'emp-2',
      documento: '102',
      nombre: 'Luis',
      categoria: 'Enfermero(a) Jefe',
      rol: 'COLABORADOR',
      servicioBaseId: 'srv-urg',
      servicioBaseNombre: 'Urgencias',
      serviciosPermitidosIds: ['srv-urg'],
    });
    expect(store.notificacionesSolicitudesCount()).toBe(1); // Solo p1 donde emp-2 es receptor PENDIENTE_PAR

    catalogos.establecerSesionBasicaSso({
      empleadoId: 'emp-coord',
      documento: '200',
      nombre: 'Coord',
      categoria: 'Enfermero(a) Jefe',
      rol: 'COORDINADOR',
      servicioBaseId: 'srv-urg',
      servicioBaseNombre: 'Urgencias',
      serviciosPermitidosIds: ['srv-urg'],
    });
    expect(store.permutasVisiblesDashboard().map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(store.notificacionesSolicitudesCount()).toBe(1); // Solo p2 de srv-urg en PENDIENTE_SUPERVISOR
  });

  it('admite permutas multi-cargo si permitePermutaEntreCargos=true y ambos cargos estan permitidos, y respeta bloqueaPermutas', () => {
    catalogos.aplicarServiciosDesdeDb([
      {
        id: 'srv-mant',
        codigo: 'MANT',
        nombre: 'Mantenimiento Equivalente',
        tipoAsistencia: 'APOYO_OPERATIVO',
        permitePermutaEntreCargos: true,
        cargosPermitidosIds: ['cat-aux', 'cat-tec'],
        cargosPermitidos: [
          { categoriaId: 'cat-aux', categoriaNombre: 'Auxiliar Operativo' },
          { categoriaId: 'cat-tec', categoriaNombre: 'Técnico' },
        ],
        reqDia: 1,
        reqNoche: 1,
      },
    ]);
    catalogos.servicioSeleccionadoId.set('srv-mant');
    catalogos.aplicarEmpleadosDesdeDb([
      {
        id: 'e-aux',
        documento: '301',
        nombre: 'Pedro Aux',
        categoriaId: 'cat-aux',
        categoria: { id: 'cat-aux', nombre: 'Auxiliar Operativo' },
        servicioBaseId: 'srv-mant',
      },
      {
        id: 'e-tec',
        documento: '302',
        nombre: 'Marta Tec',
        categoriaId: 'cat-tec',
        categoria: { id: 'cat-tec', nombre: 'Técnico' },
        servicioBaseId: 'srv-mant',
      },
      {
        id: 'e-med',
        documento: '303',
        nombre: 'Dr. Ajeno',
        categoriaId: 'cat-med',
        categoria: { id: 'cat-med', nombre: 'Médico General' },
        servicioBaseId: 'srv-mant',
      },
    ]);

    const resCompat = store.validarReglasPermuta('e-aux', 'e-tec', 10, 'M8', 'T8', {
      anio: 2026,
      mes: 11,
      totalDias: 30,
      servicioId: 'srv-mant',
      matriz: {
        'e-aux': { 10: { codigo: 'M8' } },
        'e-tec': { 10: { codigo: 'T8' } },
      },
    });
    expect(resCompat.valida).toBeTrue();
    expect(resCompat.motivo).toContain('Cargos equivalentes');

    const resNoPermitido = store.validarReglasPermuta('e-aux', 'e-med', 10, 'M8', 'T8', {
      anio: 2026,
      mes: 11,
      totalDias: 30,
      servicioId: 'srv-mant',
      matriz: {},
    });
    expect(resNoPermitido.valida).toBeFalse();

    const resDisp = store.validarReglasPermuta('e-aux', 'e-tec', 10, 'DISP', 'M8', {
      anio: 2026,
      mes: 11,
      totalDias: 30,
      servicioId: 'srv-mant',
      matriz: {},
    });
    expect(resDisp.valida).toBeFalse();
    expect(resDisp.motivo).toContain('bloqueo de permutas');
  });

  it('bloquea permutas sobre celdas fijadas 📌 y reenvía incluirBorrador al sincronizar auditorías', () => {
    const resFijadaOrigen = store.validarReglasPermuta('emp-1', 'emp-2', 5, 'M8', 'T8', {
      anio: 2026,
      mes: 11,
      totalDias: 30,
      servicioId: 'srv-urg',
      matriz: {
        'emp-1': { 5: { codigo: 'M8', fijada: true } },
        'emp-2': { 5: { codigo: 'T8' } },
      },
    });
    expect(resFijadaOrigen.valida).toBeFalse();
    expect(resFijadaOrigen.motivo).toContain('Celda fijada');

    const resFijadaDestino = store.validarReglasPermuta('emp-1', 'emp-2', 5, 'M8', 'T8', {
      anio: 2026,
      mes: 11,
      totalDias: 30,
      servicioId: 'srv-urg',
      matriz: {
        'emp-1': { 5: { codigo: 'M8' } },
        'emp-2': { 5: { codigo: 'T8', fijada: true } },
      },
    });
    expect(resFijadaDestino.valida).toBeFalse();
    expect(resFijadaDestino.motivo).toContain('Celda fijada');

    catalogos.establecerSesionBasicaSso({
      empleadoId: 'emp-th',
      documento: '999',
      nombre: 'TH',
      categoria: 'Talento Humano',
      rol: 'ADMIN_TH',
      servicioBaseId: 'srv-urg',
      servicioBaseNombre: 'Urgencias',
      serviciosPermitidosIds: ['srv-urg', 'srv-uci'],
    });

    store.sincronizarAuditoriasDesdePostgres({
      servicioId: 'srv-urg',
      tipoAccion: 'NOTA_CELDA',
      incluirBorrador: true,
    });

    expect(apiSpy.obtenerAuditorias).toHaveBeenCalledWith(
      'srv-urg',
      500,
      'NOTA_CELDA',
      undefined,
      undefined,
      undefined,
      true
    );
  });

  it('aplica los breaks resueltos por el backend al aprobar permuta y nunca hereda el break del turno previo', () => {
    catalogos.establecerSesionBasicaSso({
      documento: '101',
      empleadoId: 'emp-1',
      nombre: 'Ana Coord',
      categoria: 'Enfermero(a) Jefe',
      rol: 'COORDINADOR',
      permisos: ['TurnosCuadranteEditar'],
      servicioBaseId: 'srv-urg',
      servicioBaseNombre: 'Urgencias',
      serviciosPermitidosIds: ['srv-urg'],
    });

    catalogos.aplicarCatalogoTurnosDesdeDb([
      {
        codigo: 'ADM',
        nombre: 'Administrativo',
        horaInicio: '08:00',
        horaFin: '17:00',
        horasOrdinarias: 8,
        horasDiurnas: 8,
        horasNocturnas: 0,
        minutosAlmuerzo: 60,
        recesoHabilitado: true,
        recesoRemunerado: false,
        recesoMaxSimultaneos: 1,
        recesoTandasJson: [
          { orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', duracionMin: 60 },
          { orden: 2, etiqueta: 'T2', inicio: '13:00', fin: '14:00', duracionMin: 60 },
        ],
        colorHex: '#0ea5e9',
        descuentaBancoHoras: false,
        esNocturnoPesado: false,
        esAusencia: false,
        activo: true,
      },
      {
        codigo: 'N8',
        nombre: 'Noche 8h',
        horaInicio: '23:00',
        horaFin: '07:00',
        horasOrdinarias: 8,
        horasDiurnas: 1,
        horasNocturnas: 7,
        minutosAlmuerzo: 30,
        recesoHabilitado: true,
        recesoRemunerado: true,
        recesoMaxSimultaneos: 1,
        recesoTandasJson: [
          { orden: 1, etiqueta: 'T1', inicio: '01:00', fin: '01:30', duracionMin: 30 },
          { orden: 2, etiqueta: 'T2', inicio: '01:30', fin: '02:00', duracionMin: 30 },
        ],
        colorHex: '#312e81',
        descuentaBancoHoras: false,
        esNocturnoPesado: true,
        esAusencia: false,
        activo: true,
      },
      {
        codigo: 'L',
        nombre: 'Libre',
        horaInicio: '00:00',
        horaFin: '00:00',
        horasOrdinarias: 0,
        horasDiurnas: 0,
        horasNocturnas: 0,
        recesoHabilitado: false,
        colorHex: '#e2e8f0',
        descuentaBancoHoras: false,
        esNocturnoPesado: false,
        esAusencia: false,
        activo: true,
      },
    ]);

    // Caso 1: backend retorna breaks explícitos -> se aplican exactamente y se limpian cuando vienen null
    store.listaPermutas.set([
      makePermuta({
        id: 'perm-brk-1',
        diaOrigen: 5,
        turnoOrigen: 'ADM',
        diaDestino: 8,
        turnoDestino: 'L',
        estado: 'PENDIENTE_SUPERVISOR',
      }),
    ]);
    cuadrante.asignacionesPorPeriodo.set({
      '2026-11': {
        'emp-1': {
          5: {
            codigo: 'ADM',
            previsto: 'ADM',
            servicioEjecutorId: 'srv-urg',
            breakTandaOrden: 1,
            breakInicio: '12:00',
            breakFin: '13:00',
          },
        },
        'emp-2': {
          8: {
            codigo: 'L',
            previsto: 'L',
            servicioEjecutorId: 'srv-urg',
          },
        },
      },
    });
    apiSpy.aprobarPermuta.and.returnValue(
      of({
        cambiosAplicados: [
          {
            empleadoId: 'emp-1',
            anio: 2026,
            mes: 11,
            dia: 5,
            codigo: 'L',
            breakTandaOrden: null,
            breakInicio: null,
            breakFin: null,
          },
          {
            empleadoId: 'emp-2',
            anio: 2026,
            mes: 11,
            dia: 8,
            codigo: 'ADM',
            breakTandaOrden: 2,
            breakInicio: '13:00',
            breakFin: '14:00',
          },
        ],
      })
    );

    store.aprobarPermuta('perm-brk-1');

    const celdaEmp1 = cuadrante.asignacionesPorPeriodo()['2026-11']['emp-1'][5];
    const celdaEmp2 = cuadrante.asignacionesPorPeriodo()['2026-11']['emp-2'][8];
    expect(celdaEmp1.codigo).toBe('L');
    expect(celdaEmp1.breakTandaOrden).toBeUndefined();
    expect(celdaEmp1.breakInicio).toBeUndefined();
    expect(celdaEmp1.breakFin).toBeUndefined();
    expect(celdaEmp2.codigo).toBe('ADM');
    expect(celdaEmp2.breakTandaOrden).toBe(2);
    expect(celdaEmp2.breakInicio).toBe('13:00');
    expect(celdaEmp2.breakFin).toBe('14:00');

    // Caso 2: respaldo mismo día sin metadatos de break en respuesta -> intercambia tandas de la contraparte (no hereda la propia)
    store.listaPermutas.set([
      makePermuta({
        id: 'perm-brk-2',
        diaOrigen: 10,
        turnoOrigen: 'ADM',
        diaDestino: 10,
        turnoDestino: 'N8',
        estado: 'PENDIENTE_SUPERVISOR',
      }),
    ]);
    cuadrante.asignacionesPorPeriodo.set({
      '2026-11': {
        'emp-1': {
          10: {
            codigo: 'ADM',
            previsto: 'ADM',
            servicioEjecutorId: 'srv-urg',
            breakTandaOrden: 1,
            breakInicio: '12:00',
            breakFin: '13:00',
          },
        },
        'emp-2': {
          10: {
            codigo: 'N8',
            previsto: 'N8',
            servicioEjecutorId: 'srv-urg',
            breakTandaOrden: 2,
            breakInicio: '01:30',
            breakFin: '02:00',
          },
        },
      },
    });
    apiSpy.aprobarPermuta.and.returnValue(
      of({
        cambiosAplicados: [
          { empleadoId: 'emp-1', anio: 2026, mes: 11, dia: 10, codigo: 'N8' },
          { empleadoId: 'emp-2', anio: 2026, mes: 11, dia: 10, codigo: 'ADM' },
        ],
      })
    );

    store.aprobarPermuta('perm-brk-2');

    const c1 = cuadrante.asignacionesPorPeriodo()['2026-11']['emp-1'][10];
    const c2 = cuadrante.asignacionesPorPeriodo()['2026-11']['emp-2'][10];
    expect(c1.codigo).toBe('N8');
    expect(c1.breakTandaOrden).toBe(2);
    expect(c1.breakInicio).toBe('01:30');
    expect(c1.breakFin).toBe('02:00');
    expect(c2.codigo).toBe('ADM');
    expect(c2.breakTandaOrden).toBe(1);
    expect(c2.breakInicio).toBe('12:00');
    expect(c2.breakFin).toBe('13:00');
  });
});
