import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Logger,
  Module,
  OnModuleInit,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { extraerReglasDeEmpleado } from '../empresas/empresas-matching.util';
import { FestivosColombiaService } from '../festivos/festivos-colombia.service';
import { FestivosModule } from '../festivos/festivos.module';
import {
  calcularDiasCompensatoriosDominicales,
  calcularMetaMensualPorDiasHabiles,
  CODIGOS_TURNOS_SISTEMA_OBLIGATORIOS,
  contarDiasHabilesMes,
  contarDiasHabilesProrrateados,
  DESCANSO_MINIMO_ENTRE_TURNOS_MIN,
  esCodigoExoneracionContrato,
  esDomingo,
  esTurnoProrrateable,
  evaluarJornadaSemanalPeriodo,
  generarTandasEscalonadasDefault,
  hoyColombiaIso,
  ItemPeriodo,
  liquidarPeriodo,
  liquidarTurno,
  normalizarTandasBreak,
  obtenerHorasAmortizacionTurno,
  PLANTILLA_CST_LEY_2466,
  PLANTILLA_DECRETO_1042,
  PLANTILLA_PERSONALIZADA_DEFAULT,
  r2,
  RECARGO_EXTRA_DIURNA,
  RECARGO_EXTRA_NOCTURNA,
  RECARGO_NOCTURNO,
  recargosVigentes,
  ReglasEmpresaContrato,
  resumenNormativoPeriodo,
  seleccionarTandaBreakEquilibrada,
  SEMAFORO_BANCO_HORAS,
  sumarDiasIso,
  TandaBreakTurno,
  TOPE_HORAS_EXTRAS_SEMANALES,
  TurnoLiquidable,
  VIGENCIAS_INICIO_NOCTURNO,
  VIGENCIAS_JORNADA_SEMANAL,
  VIGENCIAS_RECARGO_DOMINICAL,
} from '../../shared/liquidacion-horas';

export interface TipoTurnoLiquidableDb {
  id: string;
  codigo: string;
  nombre: string;
  horaInicio: string;
  horaFin: string;
  horasOrdinarias: number;
  horasDiurnas: number;
  horasNocturnas: number;
  minutosAlmuerzo: number;
  recesoHabilitado?: boolean;
  recesoRemunerado?: boolean;
  recesoMaxSimultaneos?: number;
  recesoTandasJson?: unknown;
  descuentaBancoHoras: boolean;
  modoAmortizacionBanco?: string;
  horasAmortizacionBanco?: number | null;
  prorrateaMetaContrato?: boolean;
  esAusencia?: boolean;
  bloqueaPermutas?: boolean;
  esNocturnoPesado: boolean;
  esSistemaObligatorio?: boolean;
  visibleEnPaleta?: boolean;
  activo?: boolean;
}

export interface HorasPersistibles {
  hod: number;
  hon: number;
  hdfd: number;
  hdfn: number;
  hed: number;
  hen: number;
}

export function toTurnoLiquidable(
  tipo: Partial<TipoTurnoLiquidableDb> | null | undefined,
  codigo?: string,
  breakInstancia?: { breakInicio?: string | null; breakFin?: string | null } | null
): TurnoLiquidable | null {
  if (!tipo) return null;
  const cod = (tipo.codigo || codigo || '').trim().toUpperCase();
  const esAusencia =
    typeof tipo.esAusencia === 'boolean' ? tipo.esAusencia : esCodigoExoneracionContrato(cod);
  const prorrateaMetaContrato =
    typeof tipo.prorrateaMetaContrato === 'boolean'
      ? tipo.prorrateaMetaContrato
      : esCodigoExoneracionContrato(cod);
  const bloqueaPermutas =
    typeof tipo.bloqueaPermutas === 'boolean'
      ? tipo.bloqueaPermutas
      : esCodigoExoneracionContrato(cod);

  const recesoTandasJson = Array.isArray(tipo.recesoTandasJson)
    ? (tipo.recesoTandasJson as TandaBreakTurno[])
    : null;

  return {
    codigo: cod || undefined,
    horaInicio: tipo.horaInicio,
    horaFin: tipo.horaFin,
    horasOrdinarias: Number(tipo.horasOrdinarias) || 0,
    horasDiurnas: Number(tipo.horasDiurnas) || 0,
    horasNocturnas: Number(tipo.horasNocturnas) || 0,
    minutosAlmuerzo: Number(tipo.minutosAlmuerzo) || 0,
    recesoHabilitado: Boolean(tipo.recesoHabilitado),
    recesoRemunerado: Boolean(tipo.recesoRemunerado),
    recesoMaxSimultaneos:
      tipo.recesoMaxSimultaneos !== undefined ? Number(tipo.recesoMaxSimultaneos) : undefined,
    recesoTandasJson,
    breakInicio: breakInstancia?.breakInicio ?? null,
    breakFin: breakInstancia?.breakFin ?? null,
    esAusencia,
    prorrateaMetaContrato,
    bloqueaPermutas,
    descuentaBancoHoras: Boolean(tipo.descuentaBancoHoras),
    modoAmortizacionBanco:
      tipo.modoAmortizacionBanco ?? (cod === 'COMP' ? 'DIA_HABIL_EMPRESA' : 'HORAS_FIJAS'),
    horasAmortizacionBanco: tipo.horasAmortizacionBanco ?? null,
  };
}

@Injectable()
export class LiquidacionService implements OnModuleInit {
  private readonly logger = new Logger(LiquidacionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly festivosService: FestivosColombiaService
  ) {}

  onModuleInit(): void {
    this.festivosService.registrarListenerCambio(async (anio) => {
      await this.recalcularAnioYVispera(anio);
    });
  }

  private predicadoFestivo() {
    return (fechaIso: string) => this.festivosService.esFestivo(fechaIso);
  }

  private predicadoDescanso() {
    return (fechaIso: string) => esDomingo(fechaIso) || this.festivosService.esFestivo(fechaIso);
  }

  resolverReglasEmpleado(emp?: {
    empresaContratante?: Partial<ReglasEmpresaContrato> | null;
    horasSemanalesOverride?: number | null;
    horasSemanalesLey?: number | null;
  } | null): ReglasEmpresaContrato {
    return extraerReglasDeEmpleado(emp);
  }

  /** Calcula las horas legales (HOD, HON, HDFD, HDFN) de un turno que inicia en `fechaUtc` aplicando las reglas de la empresa. */
  async calcularHorasPorTipo(
    tipo: Partial<TipoTurnoLiquidableDb> | null | undefined,
    fechaUtc: Date,
    reglas?: Partial<ReglasEmpresaContrato> | null,
    breakInstancia?: { breakInicio?: string | null; breakFin?: string | null } | null
  ): Promise<HorasPersistibles> {
    if (!tipo) {
      return { hod: 0, hon: 0, hdfd: 0, hdfn: 0, hed: 0, hen: 0 };
    }
    const cod = (tipo.codigo || '').trim().toUpperCase();
    if (!cod || cod === 'BLANCO') {
      return { hod: 0, hon: 0, hdfd: 0, hdfn: 0, hed: 0, hen: 0 };
    }
    const fechaIso = fechaUtc.toISOString().substring(0, 10);
    const sigIso = sumarDiasIso(fechaIso, 1);
    await this.festivosService.asegurarAnios([
      Number(fechaIso.substring(0, 4)),
      Number(sigIso.substring(0, 4)),
    ]);

    const turnoLiq = toTurnoLiquidable(tipo, cod, breakInstancia);
    const liq = liquidarTurno(turnoLiq, fechaIso, this.predicadoDescanso(), reglas);
    return {
      hod: liq.hod,
      hon: liq.hon,
      hdfd: liq.hdfd,
      hdfn: liq.hdfn,
      hed: 0,
      hen: 0,
    };
  }

  async calcularHorasPorCodigo(
    codigo: string,
    fechaUtc: Date,
    reglas?: Partial<ReglasEmpresaContrato> | null
  ): Promise<HorasPersistibles> {
    const cod = (codigo || '').trim().toUpperCase();
    if (!cod || cod === 'BLANCO') {
      return { hod: 0, hon: 0, hdfd: 0, hdfn: 0, hed: 0, hen: 0 };
    }
    const tipo = await this.prisma.tipoTurno.findUnique({ where: { codigo: cod } });
    return this.calcularHorasPorTipo(tipo, fechaUtc, reglas);
  }

  /** Recalcula y persiste `hod, hon, hdfd, hdfn` en un subconjunto filtrado de `asignaciones_turno`. */
  async recalcularAsignaciones(
    whereClause: Record<string, any> = {},
    tx?: Prisma.TransactionClient
  ): Promise<{
    evaluadas: number;
    actualizadas: number;
  }> {
    const db = tx || this.prisma;
    const asignaciones = await db.asignacionTurno.findMany({
      where: whereClause,
      include: {
        tipoTurno: true,
        empleado: {
          select: {
            horasSemanalesOverride: true,
            horasSemanalesLey: true,
            empresaContratante: true,
          },
        },
      },
    });
    if (asignaciones.length === 0) {
      return { evaluadas: 0, actualizadas: 0 };
    }

    const aniosSet = new Set<number>();
    for (const a of asignaciones) {
      const y = new Date(a.fecha).getUTCFullYear();
      aniosSet.add(y);
      aniosSet.add(y + 1);
    }
    await this.festivosService.asegurarAnios(Array.from(aniosSet));

    const pred = this.predicadoDescanso();
    const pendientes: Array<{ id: string } & HorasPersistibles> = [];

    for (const a of asignaciones) {
      const fechaIso = new Date(a.fecha).toISOString().substring(0, 10);
      const cod = (a.tipoTurno?.codigo || '').trim().toUpperCase();
      const reglas = this.resolverReglasEmpleado((a as any).empleado);
      const liq =
        !cod || cod === 'BLANCO'
          ? { hod: 0, hon: 0, hdfd: 0, hdfn: 0 }
          : liquidarTurno(
              toTurnoLiquidable(a.tipoTurno, cod, {
                breakInicio: (a as any).breakInicio,
                breakFin: (a as any).breakFin,
              }),
              fechaIso,
              pred,
              reglas
            );

      if (
        Math.abs((a.hod || 0) - liq.hod) > 0.001 ||
        Math.abs((a.hon || 0) - liq.hon) > 0.001 ||
        Math.abs((a.hdfd || 0) - liq.hdfd) > 0.001 ||
        Math.abs((a.hdfn || 0) - liq.hdfn) > 0.001 ||
        (a.hed || 0) !== 0 ||
        (a.hen || 0) !== 0
      ) {
        pendientes.push({
          id: a.id,
          hod: liq.hod,
          hon: liq.hon,
          hdfd: liq.hdfd,
          hdfn: liq.hdfn,
          hed: 0,
          hen: 0,
        });
      }
    }

    const CHUNK = 200;
    for (let i = 0; i < pendientes.length; i += CHUNK) {
      const lote = pendientes.slice(i, i + CHUNK);
      const ops = lote.map((item) =>
        db.asignacionTurno.update({
          where: { id: item.id },
          data: {
            hod: item.hod,
            hon: item.hon,
            hdfd: item.hdfd,
            hdfn: item.hdfn,
            hed: item.hed,
            hen: item.hen,
          },
        })
      );
      if (tx) {
        await Promise.all(ops);
      } else {
        await this.prisma.$transaction(ops);
      }
    }

    return { evaluadas: asignaciones.length, actualizadas: pendientes.length };
  }

  /**
   * Recalcula todo el año `anio` más el 31 de diciembre de `anio - 1` (turnos que cruzan medianoche hacia ene-1),
   * respetando la inmutabilidad estricta de cuadrantes en estado `CERRADO_NOMINA`.
   */
  async recalcularAnioYVispera(anio: number): Promise<{ evaluadas: number; actualizadas: number }> {
    const desde = new Date(Date.UTC(anio - 1, 11, 31));
    const hasta = new Date(Date.UTC(anio, 11, 31, 23, 59, 59));
    const res = await this.recalcularAsignaciones({
      fecha: { gte: desde, lte: hasta },
      cuadrante: { estado: { not: 'CERRADO_NOMINA' } },
    });

    // Reconsolidar saldos abiertos de Banco de Horas en cuadrantes PUBLICADO / VALIDADO del año afectado (nunca CERRADO_NOMINA)
    const abiertos = await this.prisma.cuadrante?.findMany({
      where: {
        OR: [{ anio }, { anio: anio - 1, mes: 12 }],
        estado: { in: ['PUBLICADO', 'VALIDADO'] },
      },
      select: { servicioId: true, anio: true, mes: true },
    });
    if (Array.isArray(abiertos) && abiertos.length > 0) {
      const primerPorSrv = new Map<string, { anio: number; mes: number }>();
      for (const c of abiertos) {
        const curNum = c.anio * 100 + c.mes;
        const prev = primerPorSrv.get(c.servicioId);
        if (!prev || curNum < prev.anio * 100 + prev.mes) {
          primerPorSrv.set(c.servicioId, { anio: c.anio, mes: c.mes });
        }
      }
      for (const [srvId, per] of primerPorSrv.entries()) {
        await this.consolidarSaldosBancoServicio(srvId, per.anio, per.mes, new Map(), true);
      }
    }

    if (res.actualizadas > 0) {
      this.logger.log(
        `Recalculadas ${res.actualizadas}/${res.evaluadas} asignaciones tras cambio normativo/festivos de ${anio} (periodos CERRADO_NOMINA protegidos).`
      );
    }
    return res;
  }

  /**
   * Sincroniza y rebalancea las tandas de break en asignaciones de cuadrantes abiertos tras editar un `TipoTurno`:
   * - `CERRADO_NOMINA`: intocable.
   * - `BORRADOR`: si se desactivó el break lo limpia; si sigue activo actualiza horarios y redistribuye equitativamente
   *   las celdas no fijadas (`fijada = false`) entre las tandas vigentes del turno.
   * - `PUBLICADO` / `VALIDADO`: limpia si se desactivó el break o actualiza el horario de la tanda ya asignada sin
   *   reubicar silenciosamente colaboradores entre tandas (el coordinador puede rebalancear en 1 clic).
   */
  async sincronizarBreaksPorTipoTurno(tipoTurnoId: string): Promise<number> {
    if (typeof this.prisma.tipoTurno?.findUnique !== 'function') return 0;
    const tipo = await this.prisma.tipoTurno.findUnique({ where: { id: tipoTurnoId } });
    if (!tipo) return 0;

    const asigs = await this.prisma.asignacionTurno.findMany({
      where: {
        tipoTurnoId,
        cuadrante: { estado: { not: 'CERRADO_NOMINA' } },
      },
      select: {
        id: true,
        fecha: true,
        empleadoId: true,
        fijada: true,
        breakTandaOrden: true,
        breakInicio: true,
        breakFin: true,
        cuadrante: { select: { servicioId: true, estado: true } },
      },
      orderBy: [{ fecha: 'asc' }, { empleadoId: 'asc' }],
    });
    if (!Array.isArray(asigs) || asigs.length === 0) return 0;

    const recesoActivo = Boolean(
      tipo.recesoHabilitado && !tipo.esAusencia && Number(tipo.horasOrdinarias || 0) > 0
    );
    const cambios: Array<{
      id: string;
      breakTandaOrden: number | null;
      breakInicio: string | null;
      breakFin: string | null;
    }> = [];

    if (!recesoActivo) {
      for (const a of asigs) {
        if (a.breakTandaOrden !== null || a.breakInicio !== null || a.breakFin !== null) {
          cambios.push({
            id: a.id,
            breakTandaOrden: null,
            breakInicio: null,
            breakFin: null,
          });
        }
      }
    } else {
      const es24 = Number(tipo.horasOrdinarias || 0) >= 24;
      let tandas = normalizarTandasBreak(
        tipo.recesoTandasJson as TandaBreakTurno[] | null | undefined,
        tipo.horaInicio || '07:00',
        tipo.horaFin || '15:00',
        es24
      );
      if (tandas.length === 0) {
        tandas = generarTandasEscalonadasDefault(
          tipo.horaInicio || '07:00',
          tipo.horaFin || '15:00',
          1,
          Math.max(15, Number(tipo.minutosAlmuerzo) || 60),
          es24
        );
      }
      if (tandas.length === 0) return 0;

      const borradoresPorGrupo = new Map<string, typeof asigs>();

      for (const a of asigs) {
        const estado = String(a.cuadrante?.estado || 'BORRADOR').toUpperCase();
        if (estado === 'BORRADOR') {
          const fechaIso = new Date(a.fecha).toISOString().substring(0, 10);
          const srvId = a.cuadrante?.servicioId || 'default';
          const key = `${srvId}::${fechaIso}`;
          const list = borradoresPorGrupo.get(key) || [];
          list.push(a);
          borradoresPorGrupo.set(key, list);
        } else {
          // PUBLICADO / VALIDADO: conservar orden de tanda si sigue vigente; solo sincronizar horarios
          const target = tandas.find((t) => t.orden === a.breakTandaOrden) || tandas[0];
          if (
            a.breakTandaOrden !== target.orden ||
            a.breakInicio !== target.inicio ||
            a.breakFin !== target.fin
          ) {
            cambios.push({
              id: a.id,
              breakTandaOrden: target.orden,
              breakInicio: target.inicio,
              breakFin: target.fin,
            });
          }
        }
      }

      for (const grupo of borradoresPorGrupo.values()) {
        const conteos: Record<number, number> = {};
        const diaNum = new Date(grupo[0].fecha).getUTCDate();

        // 1) Respetar celdas fijadas primero
        for (const a of grupo) {
          if (!a.fijada) continue;
          const target = tandas.find((t) => t.orden === a.breakTandaOrden) || tandas[0];
          conteos[target.orden] = (conteos[target.orden] || 0) + 1;
          if (
            a.breakTandaOrden !== target.orden ||
            a.breakInicio !== target.inicio ||
            a.breakFin !== target.fin
          ) {
            cambios.push({
              id: a.id,
              breakTandaOrden: target.orden,
              breakInicio: target.inicio,
              breakFin: target.fin,
            });
          }
        }

        // 2) Rebalancear equitativamente celdas no fijadas en BORRADOR
        for (const a of grupo) {
          if (a.fijada) continue;
          const elegida = seleccionarTandaBreakEquilibrada(tandas, conteos, Math.max(0, diaNum - 1));
          if (!elegida) continue;
          conteos[elegida.orden] = (conteos[elegida.orden] || 0) + 1;
          if (
            a.breakTandaOrden !== elegida.orden ||
            a.breakInicio !== elegida.inicio ||
            a.breakFin !== elegida.fin
          ) {
            cambios.push({
              id: a.id,
              breakTandaOrden: elegida.orden,
              breakInicio: elegida.inicio,
              breakFin: elegida.fin,
            });
          }
        }
      }
    }

    const CHUNK = 200;
    for (let i = 0; i < cambios.length; i += CHUNK) {
      const lote = cambios.slice(i, i + CHUNK);
      const ops = lote.map((c) =>
        this.prisma.asignacionTurno.update({
          where: { id: c.id },
          data: {
            breakTandaOrden: c.breakTandaOrden,
            breakInicio: c.breakInicio,
            breakFin: c.breakFin,
          },
        })
      );
      await this.prisma.$transaction(ops);
    }

    return cambios.length;
  }

  async recalcularPorTipoTurno(
    tipoTurnoId: string
  ): Promise<{ evaluadas: number; actualizadas: number; breaksActualizados?: number }> {
    const breaksActualizados = await this.sincronizarBreaksPorTipoTurno(tipoTurnoId);
    const res = await this.recalcularAsignaciones({
      tipoTurnoId,
      cuadrante: { estado: { not: 'CERRADO_NOMINA' } },
    });

    // Propagar también al Banco de Horas de cuadrantes PUBLICADOS afectados (sin tocar CERRADO_NOMINA)
    const asigsAfectadas = await this.prisma.asignacionTurno.findMany({
      where: {
        tipoTurnoId,
        cuadrante: { estado: { in: ['PUBLICADO', 'VALIDADO'] } },
      },
      select: {
        cuadrante: { select: { servicioId: true, anio: true, mes: true } },
        empleado: { select: { servicioBaseId: true } },
      },
    });
    const primerPeriodoPorSrv = new Map<string, { anio: number; mes: number }>();
    for (const row of asigsAfectadas) {
      for (const srvId of new Set([row.cuadrante.servicioId, row.empleado.servicioBaseId])) {
        const prev = primerPeriodoPorSrv.get(srvId);
        const curNum = row.cuadrante.anio * 100 + row.cuadrante.mes;
        if (!prev || curNum < prev.anio * 100 + prev.mes) {
          primerPeriodoPorSrv.set(srvId, { anio: row.cuadrante.anio, mes: row.cuadrante.mes });
        }
      }
    }
    for (const [srvId, per] of primerPeriodoPorSrv.entries()) {
      await this.consolidarSaldosBancoServicio(srvId, per.anio, per.mes, new Map(), true);
    }

    return { ...res, breaksActualizados };
  }

  /**
   * Recalcula asignaciones y saldos abiertos (`BORRADOR`, `PUBLICADO`, `VALIDADO`) cuando Talento Humano
   * actualiza los parámetros de una `EmpresaContratante`. Respeta estrictamente `CERRADO_NOMINA`.
   */
  async recalcularPorEmpresa(empresaId: string): Promise<{ evaluadas: number; actualizadas: number }> {
    const res = await this.recalcularAsignaciones({
      empleado: { empresaContratanteId: empresaId },
      cuadrante: { estado: { not: 'CERRADO_NOMINA' } },
    });

    const cuadrantesAbiertos = await this.prisma.cuadrante.findMany({
      where: {
        estado: { in: ['PUBLICADO', 'VALIDADO'] },
        OR: [
          { servicio: { empleadosBase: { some: { empresaContratanteId: empresaId } } } },
          { asignaciones: { some: { empleado: { empresaContratanteId: empresaId } } } },
        ],
      },
      select: { servicioId: true, anio: true, mes: true },
    });

    const primerPorSrv = new Map<string, { anio: number; mes: number }>();
    for (const c of cuadrantesAbiertos) {
      const curNum = c.anio * 100 + c.mes;
      const prev = primerPorSrv.get(c.servicioId);
      if (!prev || curNum < prev.anio * 100 + prev.mes) {
        primerPorSrv.set(c.servicioId, { anio: c.anio, mes: c.mes });
      }
    }
    for (const [srvId, per] of primerPorSrv.entries()) {
      await this.consolidarSaldosBancoServicio(srvId, per.anio, per.mes, new Map(), true);
    }

    return res;
  }

  /**
   * Consolida y retorna los saldos del Banco de Horas de `servicioId` en `(anio, mes)` calculados
   * autoritativamente desde PostgreSQL `asignaciones_turno`, `tipos_turno` y `empresas_contratantes`.
   * Si `cascada = true`, encadena el recálculo hacia meses posteriores abiertos (`PUBLICADO` / `VALIDADO`),
   * protegiendo `CERRADO_NOMINA`.
   */
  async consolidarSaldosBancoServicio(
    servicioId: string,
    anio: number,
    mes: number,
    fallbacksSaldoInicial = new Map<string, number>(),
    cascada = true,
    tx?: Prisma.TransactionClient,
    opciones?: {
      resetPagosNomina?: boolean;
      liquidarABancoCeroEmpIds?: string[];
    }
  ): Promise<void> {
    const db = tx || this.prisma;
    const primerDia = new Date(Date.UTC(anio, mes - 1, 1));
    const ultimoDia = new Date(Date.UTC(anio, mes, 0, 23, 59, 59));

    await this.festivosService.asegurarAnios([anio, anio + 1]);
    const pred = this.predicadoDescanso();
    const predFest = this.predicadoFestivo();
    const resumenHabiles = contarDiasHabilesMes(anio, mes, predFest);

    const extraEmpIds = Array.from(fallbacksSaldoInicial.keys());
    const empleados = await db.empleado.findMany({
      where: {
        OR: [
          { servicioBaseId: servicioId },
          ...(extraEmpIds.length > 0 ? [{ id: { in: extraEmpIds } }] : []),
        ],
      },
      include: {
        empresaContratante: true,
      },
    });
    if (empleados.length === 0) return;

    const empIds = empleados.map((e) => e.id);
    const [asignacionesMes, saldosPreviosDb, saldosMesActualDb, solicitudesAprobadasMes] = await Promise.all([
      db.asignacionTurno.findMany({
        where: {
          empleadoId: { in: empIds },
          fecha: { gte: primerDia, lte: ultimoDia },
        },
        include: { tipoTurno: true },
      }),
      // Busca el último saldo consolidado estrictamente anterior a (anio, mes), soportando saltos de mes
      db.bancoHorasSaldo.findMany({
        where: {
          empleadoId: { in: empIds },
          OR: [{ anio: { lt: anio } }, { anio, mes: { lt: mes } }],
        },
        orderBy: [{ anio: 'desc' }, { mes: 'desc' }],
        select: { empleadoId: true, saldoFinalAcumulado: true },
      }),
      db.bancoHorasSaldo.findMany({
        where: {
          empleadoId: { in: empIds },
          anio,
          mes,
        },
        select: { empleadoId: true, horasPagadasNomina: true },
      }),
      typeof (db as any).solicitudTiempoAdicional?.findMany === 'function'
        ? (db as any).solicitudTiempoAdicional.findMany({
            where: {
              empleadoId: { in: empIds },
              anio,
              mes,
              estado: 'APROBADA',
            },
          })
        : Promise.resolve([]),
    ]);

    const mapaPrevDb = new Map<string, number>();
    for (const s of saldosPreviosDb) {
      if (!mapaPrevDb.has(s.empleadoId)) {
        mapaPrevDb.set(s.empleadoId, s.saldoFinalAcumulado);
      }
    }

    const mapaPagosMesActualDb = new Map<string, number>();
    for (const s of Array.isArray(saldosMesActualDb) ? saldosMesActualDb : []) {
      const hPag = Number((s as any).horasPagadasNomina) || 0;
      if (hPag > 0) {
        mapaPagosMesActualDb.set(s.empleadoId, r2(hPag));
      }
    }
    const setLiquidarCero = new Set<string>(opciones?.liquidarABancoCeroEmpIds || []);

    const asigsPorEmp = new Map<string, typeof asignacionesMes>();
    for (const a of asignacionesMes) {
      const lista = asigsPorEmp.get(a.empleadoId) || [];
      lista.push(a);
      asigsPorEmp.set(a.empleadoId, lista);
    }

    const horasAdicPorEmp = new Map<string, number>();
    for (const sol of Array.isArray(solicitudesAprobadasMes) ? solicitudesAprobadasMes : []) {
      const hEff = Number(sol.horasAprobadas ?? sol.horasCalculadas) || 0;
      if (hEff > 0) {
        horasAdicPorEmp.set(sol.empleadoId, r2((horasAdicPorEmp.get(sol.empleadoId) || 0) + hEff));
      }
    }

    const upserts = empleados.map((emp) => {
      const reglas = this.resolverReglasEmpleado(emp as any);
      const empresaCodigoSnapshot =
        (emp as any).empresaContratante?.codigo || reglas.codigo || 'CST_DEFAULT';
      const lista = asigsPorEmp.get(emp.id) || [];
      let horasAmortizadasComp = 0;
      const items: ItemPeriodo[] = [];

      for (const a of lista) {
        const cod = (a.tipoTurno?.codigo || '').trim().toUpperCase();
        if (!cod || cod === 'BLANCO') continue;
        const turnoLiq = toTurnoLiquidable(a.tipoTurno, cod, {
          breakInicio: (a as any).breakInicio,
          breakFin: (a as any).breakFin,
        });
        horasAmortizadasComp += obtenerHorasAmortizacionTurno(
          turnoLiq,
          reglas.horasSemanalesContrato,
          reglas.diasBaseSemana
        );
        items.push({
          fechaIso: new Date(a.fecha).toISOString().substring(0, 10),
          codigo: cod,
          turno: turnoLiq,
        });
      }
      horasAmortizadasComp = r2(horasAmortizadasComp);
      const horasAdicionalesEmp = horasAdicPorEmp.get(emp.id) || 0;
      const horasTrabajadas = r2(liquidarPeriodo(items, pred, reglas).total + horasAdicionalesEmp);
      const diasHabilesProrrateados = contarDiasHabilesProrrateados(items, predFest);
      const meta = calcularMetaMensualPorDiasHabiles(
        reglas.horasSemanalesContrato,
        resumenHabiles.diasHabilesMes,
        diasHabilesProrrateados,
        reglas.diasBaseSemana
      );
      const saldoInicial = r2(
        mapaPrevDb.get(emp.id) ?? fallbacksSaldoInicial.get(emp.id) ?? 0
      );
      const tieneTurnosOperativos = horasTrabajadas > 0 || horasAmortizadasComp > 0;
      const diferenciaMes =
        reglas.usaBancoHoras === false
          ? 0
          : tieneTurnosOperativos
            ? r2(horasTrabajadas - meta.horasContratadasEfectivas - horasAmortizadasComp)
            : 0;
      const saldoAntesPago = r2(saldoInicial + diferenciaMes);
      let horasPagadasNomina = 0;
      if (opciones?.resetPagosNomina) {
        horasPagadasNomina = 0;
      } else if (setLiquidarCero.has(emp.id)) {
        horasPagadasNomina = saldoAntesPago > 0 ? saldoAntesPago : 0;
      } else {
        horasPagadasNomina = r2(Math.max(0, mapaPagosMesActualDb.get(emp.id) || 0));
      }
      const saldoFinalAcumulado = r2(saldoAntesPago - horasPagadasNomina);

      return db.bancoHorasSaldo.upsert({
        where: {
          empleadoId_anio_mes: { empleadoId: emp.id, anio, mes },
        },
        update: {
          saldoInicial,
          horasTrabajadas,
          horasContratadasNominales: meta.horasContratadasNominales,
          horasExoneradas: meta.horasExoneradas,
          horasContratadas: meta.horasContratadasEfectivas,
          diasHabilesMes: meta.diasHabilesMes,
          diasHabilesProrrateados: meta.diasHabilesProrrateados,
          horasSemanalesAplicadas: meta.horasSemanalesAplicadas,
          empresaCodigoSnapshot,
          horasAmortizadasComp,
          diferenciaMes,
          horasPagadasNomina,
          saldoFinalAcumulado,
        },
        create: {
          empleadoId: emp.id,
          anio,
          mes,
          saldoInicial,
          horasTrabajadas,
          horasContratadasNominales: meta.horasContratadasNominales,
          horasExoneradas: meta.horasExoneradas,
          horasContratadas: meta.horasContratadasEfectivas,
          diasHabilesMes: meta.diasHabilesMes,
          diasHabilesProrrateados: meta.diasHabilesProrrateados,
          horasSemanalesAplicadas: meta.horasSemanalesAplicadas,
          empresaCodigoSnapshot,
          horasAmortizadasComp,
          diferenciaMes,
          horasPagadasNomina,
          saldoFinalAcumulado,
        },
      });
    });

    if (tx) {
      for (const op of upserts) {
        await op;
      }
    } else {
      await this.prisma.$transaction(upserts);
    }

    if (cascada) {
      await this.recalcularCascadaPosterior(servicioId, empIds, anio, mes, db);
    }
  }

  /**
   * Elimina los saldos consolidados del mes revertido a BORRADOR y recalcula en cascada
   * los periodos posteriores abiertos (`PUBLICADO` / `VALIDADO`) para mantener la continuidad del arrastre
   * sin alterar jamás periodos ya cerrados en `CERRADO_NOMINA`.
   */
  async invalidarSaldosMesYCascada(
    servicioId: string,
    anio: number,
    mes: number,
    tx?: Prisma.TransactionClient
  ): Promise<void> {
    const db = tx || this.prisma;
    const empleados = await db.empleado.findMany({
      where: { servicioBaseId: servicioId },
      select: { id: true },
    });
    if (empleados.length === 0) return;

    const empIds = empleados.map((e) => e.id);
    await db.bancoHorasSaldo.deleteMany({
      where: {
        empleadoId: { in: empIds },
        anio,
        mes,
      },
    });

    await this.recalcularCascadaPosterior(servicioId, empIds, anio, mes, db);
  }

  private async recalcularCascadaPosterior(
    servicioId: string,
    empIds: string[],
    anio: number,
    mes: number,
    db: Prisma.TransactionClient | PrismaService
  ): Promise<void> {
    const [cuadrantesPost, saldosPost] = await Promise.all([
      db.cuadrante.findMany({
        where: {
          servicioId,
          OR: [{ anio: { gt: anio } }, { anio, mes: { gt: mes } }],
        },
        select: { anio: true, mes: true, estado: true },
      }),
      db.bancoHorasSaldo.findMany({
        where: {
          empleadoId: { in: empIds },
          OR: [{ anio: { gt: anio } }, { anio, mes: { gt: mes } }],
        },
        distinct: ['anio', 'mes'],
        select: { anio: true, mes: true },
      }),
    ]);

    const periodosNoRecalculables = new Set<string>(
      cuadrantesPost
        .filter((c) => c.estado === 'CERRADO_NOMINA' || c.estado === 'BORRADOR')
        .map((c) => `${c.anio}-${c.mes}`)
    );

    const mapaPeriodos = new Map<string, { anio: number; mes: number }>();
    for (const c of cuadrantesPost) {
      if (c.estado === 'PUBLICADO' || c.estado === 'VALIDADO') {
        mapaPeriodos.set(`${c.anio}-${c.mes}`, { anio: c.anio, mes: c.mes });
      }
    }
    for (const p of saldosPost) {
      const k = `${p.anio}-${p.mes}`;
      if (!periodosNoRecalculables.has(k)) {
        mapaPeriodos.set(k, { anio: p.anio, mes: p.mes });
      }
    }

    const periodosOrdenados = Array.from(mapaPeriodos.values()).sort(
      (a, b) => a.anio * 100 + a.mes - (b.anio * 100 + b.mes)
    );

    const txAsArg = db === this.prisma ? undefined : (db as Prisma.TransactionClient);
    for (const p of periodosOrdenados) {
      await this.consolidarSaldosBancoServicio(
        servicioId,
        p.anio,
        p.mes,
        new Map(),
        false,
        txAsArg
      );
    }
  }

  /** Liquidación completa y autoritativa de un periodo (anio, mes) para Nómina / auditoría. */
  async liquidarPeriodoConsulta(anio: number, mes: number, servicioId?: string) {
    const primerDia = new Date(Date.UTC(anio, mes - 1, 1));
    const ultimoDia = new Date(Date.UTC(anio, mes, 0, 23, 59, 59));
    const primerDiaIso = `${anio}-${String(mes).padStart(2, '0')}-01`;
    const primerDiaBorde = new Date(Date.UTC(anio, mes - 1, 1 - 21));

    await this.festivosService.asegurarAnios([anio - 1, anio, anio + 1]);
    const pred = this.predicadoDescanso();
    const predFest = this.predicadoFestivo();
    const resumenHabiles = contarDiasHabilesMes(anio, mes, predFest);

    const empleados = await this.prisma.empleado.findMany({
      where: servicioId
        ? {
            OR: [
              { servicioBaseId: servicioId },
              {
                asignaciones: {
                  some: {
                    servicioEjecutorId: servicioId,
                    fecha: { gte: primerDia, lte: ultimoDia },
                  },
                },
              },
            ],
          }
        : {},
      include: {
        servicioBase: { select: { id: true, codigo: true, nombre: true } },
        categoria: { select: { nombre: true } },
        empresaContratante: true,
      },
      orderBy: [{ servicioBase: { nombre: 'asc' } }, { nombre: 'asc' }],
    });

    const empIds = empleados.map((e) => e.id);
    const [asignacionesVentana, solicitudesAprobadasPeriodo] =
      empIds.length > 0
        ? await Promise.all([
            this.prisma.asignacionTurno.findMany({
              where: {
                empleadoId: { in: empIds },
                fecha: { gte: primerDiaBorde, lte: ultimoDia },
              },
              include: { tipoTurno: true },
              orderBy: { fecha: 'asc' },
            }),
            typeof (this.prisma as any).solicitudTiempoAdicional?.findMany === 'function'
              ? (this.prisma as any).solicitudTiempoAdicional.findMany({
                  where: {
                    empleadoId: { in: empIds },
                    anio,
                    mes,
                    estado: 'APROBADA',
                    ...(servicioId ? { servicioId } : {}),
                  },
                })
              : Promise.resolve([]),
          ])
        : [[], []];

    const porEmpVentana = new Map<string, typeof asignacionesVentana>();
    for (const a of asignacionesVentana) {
      const lista = porEmpVentana.get(a.empleadoId) || [];
      lista.push(a);
      porEmpVentana.set(a.empleadoId, lista);
    }

    const adicPorEmp = new Map<string, any[]>();
    for (const sol of Array.isArray(solicitudesAprobadasPeriodo) ? solicitudesAprobadasPeriodo : []) {
      const lista = adicPorEmp.get(sol.empleadoId) || [];
      lista.push(sol);
      adicPorEmp.set(sol.empleadoId, lista);
    }

    let pendientesRecalculo = 0;
    const colaboradores = empleados.map((emp) => {
      const reglas = this.resolverReglasEmpleado(emp as any);
      const empresaDb = (emp as any).empresaContratante;
      const ventanaEmp = porEmpVentana.get(emp.id) || [];
      const esRotacionExterna = Boolean(servicioId && emp.servicioBaseId !== servicioId);

      const itemsMes: ItemPeriodo[] = [];
      const itemsVentanaSemanal: ItemPeriodo[] = [];
      let turnosComp = 0;
      let horasAmortizadasComp = 0;
      let diasVac = 0;
      let diasInc = 0;
      let diasLic = 0;
      let diasFam = 0;
      let diasProrrateoOtro = 0;

      for (const a of ventanaEmp) {
        const cod = (a.tipoTurno?.codigo || '').trim().toUpperCase();
        if (!cod || cod === 'BLANCO') continue;

        const fechaUtc = new Date(a.fecha);
        const fechaIso = fechaUtc.toISOString().substring(0, 10);
        const turno = toTurnoLiquidable(a.tipoTurno, cod, {
          breakInicio: (a as any).breakInicio,
          breakFin: (a as any).breakFin,
        });
        itemsVentanaSemanal.push({ fechaIso, codigo: cod, turno });

        if (fechaUtc < primerDia || fechaUtc > ultimoDia) continue;

        if (!esRotacionExterna || a.servicioEjecutorId === servicioId) {
          if (cod === 'VAC') diasVac++;
          else if (cod === 'INC') diasInc++;
          else if (cod === 'LIC') diasLic++;
          else if (cod === 'FAM') diasFam++;
          else if (esTurnoProrrateable(turno, cod)) diasProrrateoOtro++;

          if (a.tipoTurno?.descuentaBancoHoras) {
            turnosComp++;
            horasAmortizadasComp += obtenerHorasAmortizacionTurno(
              turno,
              reglas.horasSemanalesContrato,
              reglas.diasBaseSemana
            );
          }

          itemsMes.push({ fechaIso, codigo: cod, turno });

          const liqCelda = liquidarTurno(turno, fechaIso, pred, reglas);
          if (
            Math.abs((a.hod || 0) - liqCelda.hod) > 0.001 ||
            Math.abs((a.hon || 0) - liqCelda.hon) > 0.001 ||
            Math.abs((a.hdfd || 0) - liqCelda.hdfd) > 0.001 ||
            Math.abs((a.hdfn || 0) - liqCelda.hdfn) > 0.001
          ) {
            pendientesRecalculo++;
          }
        }
      }

      const liq = liquidarPeriodo(itemsMes, pred, reglas);
      const listaAdicEmp = adicPorEmp.get(emp.id) || [];
      let adicHod = 0;
      let adicHon = 0;
      let adicHdfd = 0;
      let adicHdfn = 0;
      let adicTotal = 0;
      const fechasDescansoSet = new Set<string>(liq.fechasDescansoLaboradas);
      const fechasDomingosSet = new Set<string>(liq.fechasDomingosLaborados);

      for (const sol of listaAdicEmp) {
        const hEff = Number(sol.horasAprobadas ?? sol.horasCalculadas) || 0;
        if (hEff <= 0) continue;
        adicHod = r2(adicHod + (Number(sol.hod) || 0));
        adicHon = r2(adicHon + (Number(sol.hon) || 0));
        adicHdfd = r2(adicHdfd + (Number(sol.hdfd) || 0));
        adicHdfn = r2(adicHdfn + (Number(sol.hdfn) || 0));
        adicTotal = r2(adicTotal + hEff);
        const fechaSolIso = sol.fecha
          ? new Date(sol.fecha).toISOString().substring(0, 10)
          : `${sol.anio}-${String(sol.mes).padStart(2, '0')}-${String(sol.dia).padStart(2, '0')}`;
        if (pred(fechaSolIso) || (Number(sol.hdfd) || 0) + (Number(sol.hdfn) || 0) > 0) {
          fechasDescansoSet.add(fechaSolIso);
        }
        if (esDomingo(fechaSolIso)) {
          fechasDomingosSet.add(fechaSolIso);
        }
        itemsVentanaSemanal.push({
          fechaIso: fechaSolIso,
          codigo: sol.tipo || 'EXTRA',
          turno: {
            codigo: sol.tipo || 'EXTRA',
            horasOrdinarias: hEff,
            horasDiurnas: hEff,
            horasNocturnas: 0,
          },
        });
      }

      const fechasDescansoFinal = Array.from(fechasDescansoSet).sort();
      const fechasDomingosFinal = Array.from(fechasDomingosSet).sort();
      const domingosLaboradosFinal = fechasDomingosFinal.length;
      const diasDescansoLaboradosFinal = fechasDescansoFinal.length;

      const semanalRaw = evaluarJornadaSemanalPeriodo(itemsVentanaSemanal, reglas);
      const semanasDelMes = semanalRaw.semanas.filter((s) => s.semanaFinIso >= primerDiaIso);
      const promediosDelMes = semanalRaw.promedios3SemanasExcedidos.filter(
        (p) => p.hastaSemana >= primerDiaIso
      );
      const semanal = {
        ...semanalRaw,
        semanas: semanasDelMes,
        promedios3SemanasExcedidos: promediosDelMes,
        semanasSobreOrdinario: semanasDelMes.filter((s) => s.excedeOrdinario).length,
        semanasSobreTopeAbsoluto: semanasDelMes.filter((s) => s.excedeTopeAbsoluto).length,
        tieneInfraccionSemanal:
          semanasDelMes.some((s) => s.excedeTopeAbsoluto) || promediosDelMes.length > 0,
      };

      const diasCompensatoriosCausados = calcularDiasCompensatoriosDominicales(
        domingosLaboradosFinal
      );
      const causaCompensatorioDominical = diasCompensatoriosCausados > 0;
      const diasHabilesProrrateados = contarDiasHabilesProrrateados(itemsMes, predFest);
      const meta = calcularMetaMensualPorDiasHabiles(
        reglas.horasSemanalesContrato,
        resumenHabiles.diasHabilesMes,
        esRotacionExterna ? 0 : diasHabilesProrrateados,
        reglas.diasBaseSemana
      );
      const normativaColaborador = resumenNormativoPeriodo(anio, mes, reglas);

      // OPCIÓN A ACTIVA (Política Pura de Banco de Horas — RN-BH01):
      // Todo tiempo adicional aprobado (prolongaciones y llamados DISP) suma su hora ordinaria base
      // al total de horasTrabajadas (alimentando el Banco de Horas para futuros descansos COMP)
      // y en la nómina del periodo solo se liquidan sus recargos normales según la franja (HOD, HON, HDFD, HDFN).
      // No se bifurca hacia columnas de Horas Extras (hed/hen/hefd/hefn = 0) para evitar doble pago
      // (dinero extra en nómina + tiempo acumulado en el Banco de Horas).
      //
      // [DOCUMENTACIÓN MODELO B — Referencia por si se reformula en el futuro]:
      // Si se requiere separar en campo de Hora Extra el excedente sobre la meta mensual:
      //   const excesoMes = Math.max(0, r2(horasTrabajadasTotales - meta.horasContratadasEfectivas));
      //   const horasAdicionalesExtras = Math.min(adicTotal, excesoMes);
      //   const horasAdicionalesNivelacion = r2(adicTotal - horasAdicionalesExtras);
      //   const ratioNivel = adicTotal > 0 ? horasAdicionalesNivelacion / adicTotal : 0;
      //   const ratioExtra = adicTotal > 0 ? horasAdicionalesExtras / adicTotal : 0;
      //   (multiplicando adicHod/adicHon/adicHdfd/adicHdfn por ratioNivel y ratioExtra respectivamente).
      const horasTrabajadasTotales = r2(liq.total + adicTotal);
      const hodFinal = r2(liq.hod + adicHod);
      const honFinal = r2(liq.hon + adicHon);
      const hdfdFinal = r2(liq.hdfd + adicHdfd);
      const hdfnFinal = r2(liq.hdfn + adicHdfn);
      const hedFinal = 0;
      const henFinal = 0;
      const hefdFinal = 0;
      const hefnFinal = 0;

      return {
        empleadoId: emp.id,
        documento: emp.documento,
        nombre: emp.nombre,
        servicioId: emp.servicioBaseId,
        servicioCodigo: emp.servicioBase?.codigo || '',
        servicioNombre: emp.servicioBase?.nombre || '',
        esRotacionExterna,
        cargo: emp.categoria?.nombre || '',
        empresaContratanteId: emp.empresaContratanteId || empresaDb?.id || null,
        empresaCodigo: empresaDb?.codigo || reglas.codigo || 'CST_DEFAULT',
        empresaNombre: empresaDb?.nombre || reglas.nombre || 'Régimen CST',
        empresaEstadoConfiguracion: empresaDb?.estadoConfiguracion || 'CONFIRMADA',
        plantillaNormativa: empresaDb?.plantillaNormativa || reglas.plantillaNormativa || 'CST_LEY_2466',
        horasSemanalesAplicadas: meta.horasSemanalesAplicadas,
        diasHabilesMes: meta.diasHabilesMes,
        diasHabilesProrrateados: esRotacionExterna ? 0 : meta.diasHabilesProrrateados,
        usaBancoHoras: reglas.usaBancoHoras !== false,
        normativaColaborador,
        horasContratoMes: meta.horasContratadasEfectivas,
        horasContratadasNominales: meta.horasContratadasNominales,
        horasExoneradas: meta.horasExoneradas,
        horasContratadasEfectivas: meta.horasContratadasEfectivas,
        hod: hodFinal,
        hon: honFinal,
        hdfd: hdfdFinal,
        hdfn: hdfnFinal,
        hed: hedFinal,
        hen: henFinal,
        hefd: hefdFinal,
        hefn: hefnFinal,
        horasAdicionalesAprobadas: adicTotal,
        horasExtrasTotales: r2(hedFinal + henFinal + hefdFinal + hefnFinal),
        horasTrabajadas: horasTrabajadasTotales,
        diasDescansoLaborados: diasDescansoLaboradosFinal,
        fechasDescansoLaboradas: fechasDescansoFinal,
        domingosLaborados: domingosLaboradosFinal,
        fechasDomingosLaborados: fechasDomingosFinal,
        causaCompensatorioDominical,
        diasCompensatoriosCausados,
        turnosCompensatoriosTomados: turnosComp,
        horasAmortizadasComp: r2(horasAmortizadasComp),
        diasVac,
        diasInc,
        diasLic,
        diasFam,
        diasProrrateoOtro,
        evaluacionSemanal: semanal,
      };
    });

    const resumenNormativo = resumenNormativoPeriodo(anio, mes);
    return {
      periodo: `${anio}-${String(mes).padStart(2, '0')}`,
      anio,
      mes,
      diasDelMes: resumenHabiles.diasDelMes,
      diasHabilesMes: resumenHabiles.diasHabilesMes,
      servicioId: servicioId || 'TODOS',
      normativaVigente: resumenNormativo,
      pendientesRecalculo,
      totalColaboradores: colaboradores.length,
      colaboradores,
    };
  }

  async obtenerCodigosNoLaboradosDinamicos(): Promise<string[]> {
    try {
      const noLab = await this.prisma.tipoTurno.findMany({
        where: { activo: true, horasOrdinarias: { lte: 0 }, codigo: { not: 'BLANCO' } },
        select: { codigo: true },
        orderBy: { codigo: 'asc' },
      });
      if (Array.isArray(noLab) && noLab.length > 0) {
        return noLab.map((t) => t.codigo);
      }
    } catch {}
    return Array.from(CODIGOS_TURNOS_SISTEMA_OBLIGATORIOS).filter((c) => c !== 'BLANCO');
  }

  /**
   * Liquida a 0h (pago en nómina) o revierte el pago del Banco de Horas para 1 o más colaboradores
   * sobre un periodo cuyo cuadrante de servicio base esté en estado `CERRADO_NOMINA`.
   * Propaga en cascada el nuevo `saldoFinalAcumulado` hacia el `saldoInicial` de meses posteriores abiertos.
   */
  async liquidarPagoBancoHorasNomina(dto: {
    anio: number;
    mes: number;
    empleadoIds: string[];
    accion: 'PAGAR_A_CERO' | 'REVERTIR';
    justificacion?: string;
    actorNombre?: string;
  }) {
    const anio = Number(dto?.anio);
    const mes = Number(dto?.mes);
    if (!Number.isInteger(anio) || !Number.isInteger(mes) || mes < 1 || mes > 12) {
      throw new BadRequestException('Debe indicar anio y mes válidos (1–12).');
    }
    const empIds = Array.from(
      new Set((Array.isArray(dto?.empleadoIds) ? dto.empleadoIds : []).filter(Boolean))
    );
    if (empIds.length === 0) {
      throw new BadRequestException('Debe seleccionar al menos un colaborador.');
    }
    if (dto.accion !== 'PAGAR_A_CERO' && dto.accion !== 'REVERTIR') {
      throw new BadRequestException('Acción inválida. Use PAGAR_A_CERO o REVERTIR.');
    }

    return this.prisma.$transaction(async (tx) => {
      const empleados = await tx.empleado.findMany({
        where: { id: { in: empIds } },
        select: {
          id: true,
          nombre: true,
          documento: true,
          servicioBaseId: true,
          servicioBase: { select: { nombre: true } },
        },
      });
      if (empleados.length === 0) {
        throw new BadRequestException('No se encontraron los colaboradores seleccionados.');
      }

      const serviciosBaseIds = Array.from(new Set(empleados.map((e) => e.servicioBaseId)));
      const cuadrantes = await tx.cuadrante.findMany({
        where: {
          anio,
          mes,
          servicioId: { in: serviciosBaseIds },
        },
        select: { servicioId: true, estado: true },
      });
      const estadoPorSrv = new Map(cuadrantes.map((c) => [c.servicioId, c.estado]));

      for (const emp of empleados) {
        const est = estadoPorSrv.get(emp.servicioBaseId);
        if (est !== 'CERRADO_NOMINA') {
          throw new ConflictException(
            `El cuadrante del servicio "${emp.servicioBase?.nombre || emp.servicioBaseId}" en ${anio}-${String(mes).padStart(2, '0')} aún no está CERRADO para Nómina (estado actual: ${est || 'SIN_PLANIFICAR'}). Cierre primero el mes antes de liquidar el Banco de Horas.`
          );
        }
      }

      // Asegurar que exista el registro consolidado base antes de aplicar el pago/reversión
      for (const srvId of serviciosBaseIds) {
        await this.consolidarSaldosBancoServicio(srvId, anio, mes, new Map(), false, tx);
      }

      const saldosActuales = await tx.bancoHorasSaldo.findMany({
        where: {
          empleadoId: { in: empIds },
          anio,
          mes,
        },
      });
      const saldoPorEmp = new Map(saldosActuales.map((s) => [s.empleadoId, s]));

      const actualizados: Array<{
        empleadoId: string;
        nombre: string;
        saldoAntesPago: number;
        horasPagadasNomina: number;
        saldoFinalAcumulado: number;
      }> = [];

      const actor = (dto.actorNombre || '').trim() || 'Gestión de Nómina';
      const mesesNombres = [
        '',
        'Enero',
        'Febrero',
        'Marzo',
        'Abril',
        'Mayo',
        'Junio',
        'Julio',
        'Agosto',
        'Septiembre',
        'Octubre',
        'Noviembre',
        'Diciembre',
      ];
      const mesNom = mesesNombres[mes] || String(mes);

      for (const emp of empleados) {
        const reg = saldoPorEmp.get(emp.id);
        if (!reg) continue;
        const saldoAntesPago = r2(Number(reg.saldoInicial || 0) + Number(reg.diferenciaMes || 0));

        let nuevoPago = 0;
        if (dto.accion === 'PAGAR_A_CERO') {
          if (saldoAntesPago <= 0) continue;
          nuevoPago = saldoAntesPago;
        } else {
          nuevoPago = 0;
        }
        const nuevoSaldoFinal = r2(saldoAntesPago - nuevoPago);

        await tx.bancoHorasSaldo.update({
          where: { id: reg.id },
          data: {
            horasPagadasNomina: nuevoPago,
            saldoFinalAcumulado: nuevoSaldoFinal,
          },
        });

        actualizados.push({
          empleadoId: emp.id,
          nombre: emp.nombre,
          saldoAntesPago,
          horasPagadasNomina: nuevoPago,
          saldoFinalAcumulado: nuevoSaldoFinal,
        });

        if (typeof (tx as any).auditoriaCambio?.create === 'function') {
          const justifBase =
            dto.accion === 'PAGAR_A_CERO'
              ? `Liquidación y pago en Nómina del Banco de Horas (${mesNom} ${anio}): +${nuevoPago}h enviadas a pago en nómina, saldo final puesto en 0h.`
              : `Reversión de pago de Banco de Horas en Nómina (${mesNom} ${anio}): se restituyen +${saldoAntesPago}h al saldo acumulado del colaborador.`;
          await tx.auditoriaCambio.create({
            data: {
              servicioId: emp.servicioBaseId,
              empleadoId: emp.id,
              actorId: actor,
              tipoAccion: 'ESTADO_CUADRANTE',
              turnoAnterior: dto.accion === 'PAGAR_A_CERO' ? `+${saldoAntesPago}h` : '0h (Pagado)',
              turnoNuevo: dto.accion === 'PAGAR_A_CERO' ? '0h (Pagado Nómina)' : `+${saldoAntesPago}h`,
              justificacion: dto.justificacion?.trim()
                ? `${justifBase} Motivo: ${dto.justificacion.trim()}`
                : justifBase,
              faseCuadrante: 'CERRADO_NOMINA',
              origenAccion: 'BANCO_HORAS_NOMINA',
              esDetalleLote: empleados.length > 1,
            },
          });
        }
      }

      for (const srvId of serviciosBaseIds) {
        const empsSrv = empleados.filter((e) => e.servicioBaseId === srvId).map((e) => e.id);
        await this.recalcularCascadaPosterior(srvId, empsSrv, anio, mes, tx);
      }

      return {
        ok: true,
        anio,
        mes,
        accion: dto.accion,
        actualizados,
      };
    }, { maxWait: 20000, timeout: 30000 });
  }
}

@Controller('api/v1/liquidacion')
export class LiquidacionController {
  constructor(private readonly service: LiquidacionService) {}

  @Get('vigencias')
  async obtenerVigencias(@Query('anio') anioStr?: string, @Query('mes') mesStr?: string) {
    const hoy = hoyColombiaIso();
    const anio = Number(anioStr) || Number(hoy.substring(0, 4));
    const mes = Number(mesStr) || Number(hoy.substring(5, 7));
    if (!Number.isInteger(anio) || !Number.isInteger(mes) || mes < 1 || mes > 12) {
      throw new BadRequestException('Parámetros anio y mes inválidos.');
    }

    const codigosNoLaborados = await this.service.obtenerCodigosNoLaboradosDinamicos();

    return {
      fechaReferenciaColombia: hoy,
      zonaHorariaOficial: 'America/Bogota',
      periodo: `${anio}-${String(mes).padStart(2, '0')}`,
      resumenPeriodo: resumenNormativoPeriodo(anio, mes),
      recargosHoy: recargosVigentes(hoy),
      plantillasEmpresa: {
        DECRETO_1042: PLANTILLA_DECRETO_1042,
        CST_LEY_2466: PLANTILLA_CST_LEY_2466,
        PERSONALIZADA: PLANTILLA_PERSONALIZADA_DEFAULT,
      },
      parametrosBase: {
        recargoNocturno: RECARGO_NOCTURNO,
        recargoExtraDiurna: RECARGO_EXTRA_DIURNA,
        recargoExtraNocturna: RECARGO_EXTRA_NOCTURNA,
        descansoMinimoEntreTurnosMinutos: DESCANSO_MINIMO_ENTRE_TURNOS_MIN,
        topeExtrasSemanalesHoras: TOPE_HORAS_EXTRAS_SEMANALES,
        semaforoBancoHoras: SEMAFORO_BANCO_HORAS,
        codigosNoLaborados,
      },
      tablasHistoricas: {
        inicioNocturno: VIGENCIAS_INICIO_NOCTURNO,
        recargoDominicalFestivo: VIGENCIAS_RECARGO_DOMINICAL,
        jornadaMaximaSemanal: VIGENCIAS_JORNADA_SEMANAL,
      },
    };
  }

  @Get('periodo')
  consultarLiquidacionPeriodo(
    @Query('anio') anioStr?: string,
    @Query('mes') mesStr?: string,
    @Query('servicioId') servicioId?: string
  ) {
    const hoy = hoyColombiaIso();
    const anio = Number(anioStr) || Number(hoy.substring(0, 4));
    const mes = Number(mesStr) || Number(hoy.substring(5, 7));
    if (!Number.isInteger(anio) || !Number.isInteger(mes) || mes < 1 || mes > 12) {
      throw new BadRequestException('Parámetros anio y mes inválidos.');
    }
    return this.service.liquidarPeriodoConsulta(anio, mes, servicioId);
  }

  @Post('recalcular')
  async recalcularPersistido(
    @Body() body?: { anio?: number; mes?: number; servicioId?: string; incluirCerrados?: boolean }
  ) {
    const filtroEstado = body?.incluirCerrados ? {} : { estado: { not: 'CERRADO_NOMINA' } };
    const where: Record<string, any> = {};
    if (body?.anio && body?.mes) {
      where.cuadrante = {
        anio: Number(body.anio),
        mes: Number(body.mes),
        ...filtroEstado,
        ...(body.servicioId ? { servicioId: body.servicioId } : {}),
      };
    } else if (body?.anio) {
      where.cuadrante = {
        anio: Number(body.anio),
        ...filtroEstado,
        ...(body.servicioId ? { servicioId: body.servicioId } : {}),
      };
    } else if (body?.servicioId) {
      where.cuadrante = { servicioId: body.servicioId, ...filtroEstado };
    } else if (!body?.incluirCerrados) {
      where.cuadrante = { ...filtroEstado };
    }

    const res = await this.service.recalcularAsignaciones(where);
    return {
      ok: true,
      ...res,
      mensaje: `Recálculo normativo completado: ${res.actualizadas} asignaciones actualizadas de ${res.evaluadas} evaluadas.`,
    };
  }

  @Post('pagar-banco-nomina')
  async pagarBancoHorasNomina(
    @Body()
    body: {
      anio: number;
      mes: number;
      empleadoIds: string[];
      accion: 'PAGAR_A_CERO' | 'REVERTIR';
      justificacion?: string;
    },
    @Req() req?: any
  ) {
    const uSso = req?.usuarioSso;
    if (uSso) {
      const perms: string[] = Array.isArray(uSso.permisos) ? uSso.permisos : [];
      const tienePermisoNomina =
        uSso.rol === 'ADMIN_TH' ||
        perms.includes('TurnosNominaGestionar') ||
        perms.includes('TurnosConfiguracionAdmin');
      if (!tienePermisoNomina) {
        throw new ForbiddenException(
          'Acceso denegado: liquidar o revertir el pago del Banco de Horas en Nómina requiere el permiso TurnosNominaGestionar.'
        );
      }
    }
    return this.service.liquidarPagoBancoHorasNomina({
      ...body,
      actorNombre: uSso?.nombre,
    });
  }
}

@Module({
  imports: [FestivosModule],
  controllers: [LiquidacionController],
  providers: [LiquidacionService],
  exports: [LiquidacionService],
})
export class LiquidacionModule {}
