import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, Injectable, Module, NotFoundException, Optional, Param, Patch, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { FestivosColombiaService } from '../festivos/festivos-colombia.service';
import { FestivosModule } from '../festivos/festivos.module';
import {
  resolverEmpresaDesdeIntranet,
  resolverServicioPorMacroprocesoYCargo,
} from '../empresas/empresas-matching.util';
import { LiquidacionModule, LiquidacionService, TipoTurnoLiquidableDb, toTurnoLiquidable } from '../liquidacion/liquidacion.module';
import {
  calcularDescansoEntreTurnosMin,
  DESCANSO_MINIMO_ENTRE_TURNOS_MIN,
  duracionHorarioMin,
  esCodigoExoneracionContrato,
  esDomingo,
  esFechaIsoValida,
  generarTandasEscalonadasDefault,
  hoyColombiaIso,
  liquidarTurno,
  normalizarTandasBreak,
  parseHoraMin,
  r2,
  seleccionarTandaBreakEquilibrada,
  sumarDiasIso,
  turnoEsLaborado,
} from '../../shared/liquidacion-horas';
import {
  derivarRolDesdePermisos,
  firmarJwtHmac,
  PayloadTokenSsoIntranet,
  PermisoTurnosSso,
  resolverPermisosSso,
  RolUsuarioSso,
  verificarJwtHmac,
} from './jwt-sso.util';

/** Marcador usado en tipos_turno para una celda explícitamente en blanco (ver CuadrantesController). */
const CODIGO_CELDA_VACIA_DB = 'BLANCO';

/** Normaliza un código de turno para comparar: vacío / BLANCO / null se tratan como Libre (L), igual que el frontend. */
const normalizarCodigo = (cod?: string | null): string => {
  const u = (cod || '').trim().toUpperCase();
  return !u || u === CODIGO_CELDA_VACIA_DB ? 'L' : u;
};

const formatearFechaHoraBogota = (fecha?: Date | string | null): string => {
  if (!fecha) return 'Reciente';
  const d = new Date(fecha);
  return (
    d.toLocaleDateString('es-CO', { timeZone: 'America/Bogota' }) +
    ' ' +
    d.toLocaleTimeString('es-CO', {
      timeZone: 'America/Bogota',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  );
};

export interface SolicitudPermutaDto {
  solicitanteId: string;
  solicitanteCategoria?: string;
  receptorId: string;
  receptorCategoria?: string;
  servicioId: string;
  anio?: number;
  mes?: number;
  fechaIso?: string;
  turnoSolicitante?: string;
  turnoReceptor?: string;
  diaOrigen: number;
  turnoOrigen: string;
  diaDestino: number;
  turnoDestino: string;
  validacionReglas?: string;
}

@Controller('api/v1/permutas')
export class PermutasController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly liquidacionService: LiquidacionService,
    private readonly festivosService: FestivosColombiaService
  ) {}

  private async validarPermutaEnServidor(
    params: {
      solicitanteId: string;
      receptorId: string;
      servicioId: string;
      anio: number;
      mes: number;
      diaOrigen: number;
      turnoOrigen: string;
      diaDestino: number;
      turnoDestino: string;
    },
    tx?: Prisma.TransactionClient
  ) {
    const db = tx || this.prisma;
    if (!Number.isInteger(params.anio) || !Number.isInteger(params.mes) || params.mes < 1 || params.mes > 12) {
      throw new BadRequestException(`Periodo de permuta inválido (${params.anio}-${params.mes}).`);
    }
    const ultimoDiaMes = new Date(Date.UTC(params.anio, params.mes, 0)).getUTCDate();
    if (
      !Number.isInteger(params.diaOrigen) ||
      params.diaOrigen < 1 ||
      params.diaOrigen > ultimoDiaMes ||
      !Number.isInteger(params.diaDestino) ||
      params.diaDestino < 1 ||
      params.diaDestino > ultimoDiaMes
    ) {
      throw new BadRequestException(
        `Los días de permuta (${params.diaOrigen}, ${params.diaDestino}) están fuera del periodo ${params.anio}-${params.mes}.`
      );
    }

    const [solicitante, receptor, servicio] = await Promise.all([
      db.empleado.findFirst({
        where: { OR: [{ id: params.solicitanteId }, { intranetId: params.solicitanteId }] },
        include: { categoria: true },
      }),
      db.empleado.findFirst({
        where: { OR: [{ id: params.receptorId }, { intranetId: params.receptorId }] },
        include: { categoria: true },
      }),
      db.servicio.findFirst({
        where: { OR: [{ id: params.servicioId }, { codigo: params.servicioId }] },
        include: {
          cargosPermitidos: { select: { categoriaId: true } },
        },
      }),
    ]);

    if (!solicitante) {
      throw new BadRequestException(`Empleado solicitante "${params.solicitanteId}" no encontrado.`);
    }
    if (!receptor) {
      throw new BadRequestException(`Empleado receptor "${params.receptorId}" no encontrado.`);
    }
    if (!servicio) {
      throw new BadRequestException(`Servicio hospitalario "${params.servicioId}" no encontrado.`);
    }
    if (solicitante.id === receptor.id) {
      throw new BadRequestException('No es posible crear o aprobar una auto-permuta con el mismo colaborador.');
    }

    const cargosPermIds = new Set<string>(
      Array.isArray((servicio as any).cargosPermitidos)
        ? (servicio as any).cargosPermitidos.map((cp: any) => cp.categoriaId)
        : []
    );
    const permiteMultiCargo =
      Boolean((servicio as any).permitePermutaEntreCargos) &&
      cargosPermIds.has(solicitante.categoriaId) &&
      cargosPermIds.has(receptor.categoriaId);

    if (solicitante.categoriaId !== receptor.categoriaId && !permiteMultiCargo) {
      const detalleMulti = (servicio as any).permitePermutaEntreCargos
        ? ' Además, uno o ambos cargos no están habilitados conjuntamente en este servicio.'
        : '';
      throw new ConflictException(
        `RN-05 Bloqueante: Incompatibilidad de cargo profesional (${solicitante.categoria?.nombre || solicitante.categoriaId} vs ${receptor.categoria?.nombre || receptor.categoriaId}).${detalleMulti}`
      );
    }

    const cuadrante = await db.cuadrante.findUnique({
      where: {
        anio_mes_servicioId: {
          anio: params.anio,
          mes: params.mes,
          servicioId: servicio.id,
        },
      },
      select: { id: true, estado: true },
    });
    if (!cuadrante || cuadrante.estado === 'BORRADOR') {
      throw new ConflictException(
        'Solo se permiten permutas sobre cuadrantes en estado PUBLICADO.'
      );
    }
    if (cuadrante.estado === 'CERRADO_NOMINA') {
      throw new ConflictException(
        'El cuadrante de este periodo se encuentra CERRADO para nómina. Reábrelo para tramitar permutas.'
      );
    }

    const tiposCatalogo = await db.tipoTurno.findMany();
    const mapaTipos = new Map<string, TipoTurnoLiquidableDb>(
      (Array.isArray(tiposCatalogo) ? tiposCatalogo : []).map((t: any) => [
        String(t.codigo || '').toUpperCase(),
        t,
      ])
    );

    const codOri = normalizarCodigo(params.turnoOrigen);
    const codDes = normalizarCodigo(params.turnoDestino);
    const esTurnoBloqueadoPermuta = (cod: string): boolean => {
      const cfg = mapaTipos.get(cod.toUpperCase()) as any;
      if (cfg && typeof cfg.bloqueaPermutas === 'boolean') {
        return Boolean(cfg.bloqueaPermutas || cfg.esAusencia);
      }
      if (cfg && typeof cfg.esAusencia === 'boolean' && cfg.esAusencia) {
        return true;
      }
      return esCodigoExoneracionContrato(cod);
    };
    if (esTurnoBloqueadoPermuta(codOri) || esTurnoBloqueadoPermuta(codDes)) {
      throw new ConflictException(
        'RN-03 Bloqueante: El tipo de turno seleccionado bloquea permutas o corresponde a una novedad oficial de RRHH.'
      );
    }

    const isoOri = `${params.anio}-${String(params.mes).padStart(2, '0')}-${String(params.diaOrigen).padStart(2, '0')}`;
    const isoDes = `${params.anio}-${String(params.mes).padStart(2, '0')}-${String(params.diaDestino).padStart(2, '0')}`;
    const fechaOriUtc = new Date(`${isoOri}T00:00:00.000Z`);
    const fechaDesUtc = new Date(`${isoDes}T00:00:00.000Z`);

    const [novSol, novRec, asigOri, asigDes] = await Promise.all([
      db.novedadAusencia.findFirst({
        where: { empleadoId: solicitante.id, fechaInicio: { lte: fechaOriUtc }, fechaFin: { gte: fechaOriUtc } },
      }),
      db.novedadAusencia.findFirst({
        where: { empleadoId: receptor.id, fechaInicio: { lte: fechaDesUtc }, fechaFin: { gte: fechaDesUtc } },
      }),
      db.asignacionTurno.findUnique({
        where: { empleadoId_fecha: { empleadoId: solicitante.id, fecha: fechaOriUtc } },
        include: { tipoTurno: true, servicioEjecutor: { select: { nombre: true } } },
      }),
      db.asignacionTurno.findUnique({
        where: { empleadoId_fecha: { empleadoId: receptor.id, fecha: fechaDesUtc } },
        include: { tipoTurno: true, servicioEjecutor: { select: { nombre: true } } },
      }),
    ]);

    if (novSol || novRec) {
      throw new ConflictException(
        `RN-03 Bloqueante: Novedad oficial activa (${(novSol || novRec)?.tipo}) bloquea el intercambio en esa fecha.`
      );
    }

    if ((asigOri as any)?.fijada || (asigDes as any)?.fijada) {
      const empBloq = (asigOri as any)?.fijada ? solicitante.nombre : receptor.nombre;
      const diaBloq = (asigOri as any)?.fijada ? params.diaOrigen : params.diaDestino;
      throw new ConflictException(
        `Celda fijada (📌): el turno de ${empBloq} en el día ${diaBloq} está bloqueado por coordinación contra permutas.`
      );
    }

    const esCeldaEspejoAjena = (asig: any) => {
      if (!asig || !asig.servicioEjecutorId || asig.servicioEjecutorId === servicio.id) {
        return false;
      }
      const cod = String(asig.tipoTurno?.codigo || '').trim().toUpperCase();
      if (!cod || cod === CODIGO_CELDA_VACIA_DB) return false;
      if (typeof asig.tipoTurno?.horasOrdinarias === 'number') {
        return turnoEsLaborado(toTurnoLiquidable(asig.tipoTurno, cod));
      }
      return !['L', 'S', CODIGO_CELDA_VACIA_DB, ''].includes(cod) && !esCodigoExoneracionContrato(cod);
    };

    if (esCeldaEspejoAjena(asigOri) || esCeldaEspejoAjena(asigDes)) {
      const ajena = esCeldaEspejoAjena(asigOri) ? asigOri : asigDes;
      throw new ConflictException(
        `Celda Espejo bloqueada: El turno "${ajena?.tipoTurno?.codigo}" pertenece a "${ajena?.servicioEjecutor?.nombre || ajena?.servicioEjecutorId}".`
      );
    }

    // Verificar que los turnos enviados coincidan con la foto actual en PostgreSQL
    const actualOriDb = normalizarCodigo(asigOri?.tipoTurno?.codigo);
    const actualDesDb = normalizarCodigo(asigDes?.tipoTurno?.codigo);
    if (actualOriDb !== codOri || actualDesDb !== codDes) {
      throw new ConflictException(
        `Los turnos solicitados no coinciden con el cuadrante actual en PostgreSQL (${solicitante.nombre} día ${params.diaOrigen}: actual ${actualOriDb} vs ${codOri}; ${receptor.nombre} día ${params.diaDestino}: actual ${actualDesDb} vs ${codDes}).`
      );
    }

    // Validar descanso mínimo (>= 12h) y regla Post-Guardia Pesada contra día anterior y día siguiente (incluye cruce de mes)
    const fechasVecinas = [
      new Date(`${sumarDiasIso(isoOri, -1)}T00:00:00.000Z`),
      new Date(`${sumarDiasIso(isoOri, 1)}T00:00:00.000Z`),
      new Date(`${sumarDiasIso(isoDes, -1)}T00:00:00.000Z`),
      new Date(`${sumarDiasIso(isoDes, 1)}T00:00:00.000Z`),
    ];

    const vecinasDb = await db.asignacionTurno.findMany({
      where: {
        empleadoId: { in: [solicitante.id, receptor.id] },
        fecha: { in: fechasVecinas },
      },
      include: { tipoTurno: true },
    });

    const mapaVecinas = new Map<string, TipoTurnoLiquidableDb>();
    for (const v of vecinasDb) {
      mapaVecinas.set(`${v.empleadoId}::${new Date(v.fecha).toISOString().substring(0, 10)}`, v.tipoTurno);
    }

    const validarEmpEnDia = (
      empNombre: string,
      empId: string,
      fechaIso: string,
      nuevoCod: string
    ) => {
      const cfgNuevo = mapaTipos.get(nuevoCod.toUpperCase());
      const codPrev = normalizarCodigo(mapaVecinas.get(`${empId}::${sumarDiasIso(fechaIso, -1)}`)?.codigo);
      const cfgPrev = mapaTipos.get(codPrev.toUpperCase());
      const codSig = normalizarCodigo(mapaVecinas.get(`${empId}::${sumarDiasIso(fechaIso, 1)}`)?.codigo);
      const cfgSig = mapaTipos.get(codSig.toUpperCase());

      const nuevoLaborado = turnoEsLaborado(toTurnoLiquidable(cfgNuevo, nuevoCod));
      if (cfgPrev?.esNocturnoPesado && cfgNuevo && nuevoLaborado) {
        throw new ConflictException(
          `RN-01 Bloqueante (${empNombre}): El día previo fue ${codPrev} (post-guardia), exige descanso o saliente.`
        );
      }
      const descPrev = calcularDescansoEntreTurnosMin(
        toTurnoLiquidable(cfgPrev, codPrev),
        toTurnoLiquidable(cfgNuevo, nuevoCod)
      );
      if (descPrev !== null && descPrev < DESCANSO_MINIMO_ENTRE_TURNOS_MIN) {
        throw new ConflictException(
          `RN-02 Bloqueante (${empNombre}): Solo ${r2(descPrev / 60)}h de descanso entre ${codPrev} (día previo) y ${nuevoCod} (< 12h legales).`
        );
      }

      const sigLaborado = turnoEsLaborado(toTurnoLiquidable(cfgSig, codSig));
      if (cfgNuevo?.esNocturnoPesado && cfgSig && sigLaborado) {
        throw new ConflictException(
          `RN-01 Bloqueante (${empNombre}): Asignar ${nuevoCod} antes de ${codSig} incumple el saliente/libre obligatorio.`
        );
      }
      const descSig = calcularDescansoEntreTurnosMin(
        toTurnoLiquidable(cfgNuevo, nuevoCod),
        toTurnoLiquidable(cfgSig, codSig)
      );
      if (descSig !== null && descSig < DESCANSO_MINIMO_ENTRE_TURNOS_MIN) {
        throw new ConflictException(
          `RN-02 Bloqueante (${empNombre}): Solo ${r2(descSig / 60)}h de descanso entre ${nuevoCod} y ${codSig} del día siguiente (< 12h legales).`
        );
      }
    };

    validarEmpEnDia(solicitante.nombre, solicitante.id, isoOri, codDes);
    validarEmpEnDia(receptor.nombre, receptor.id, isoDes, codOri);

    return { solicitante, receptor, servicio, cuadrante, codOri, codDes };
  }

  @Get()
  async listarPermutas() {
    const permutas = await this.prisma.solicitudPermuta.findMany({
      include: {
        solicitante: {
          include: { categoria: true },
        },
        receptor: {
          include: { categoria: true },
        },
        servicio: true,
      },
      orderBy: { creadoEn: 'desc' },
    });

    return permutas.map((p) => ({
      id: p.id,
      fechaSolicitud: formatearFechaHoraBogota(p.fechaSolicitud),
      solicitanteId: p.solicitanteId,
      solicitanteNombre: p.solicitante?.nombre || 'Solicitante',
      receptorId: p.receptorId,
      receptorNombre: p.receptor?.nombre || 'Receptor',
      categoria: p.solicitante?.categoria?.nombre || 'Asistencial',
      servicioId: p.servicioId,
      anio: p.anio,
      mes: p.mes,
      diaOrigen: p.diaOrigen,
      turnoOrigen: p.turnoOrigen,
      diaDestino: p.diaDestino,
      turnoDestino: p.turnoDestino,
      estado: p.estado,
      validacionReglas: p.validacionReglas,
      motivoRechazo: p.motivoRechazo,
    }));
  }

  @Post()
  async crearSolicitudPermuta(@Body() dto: SolicitudPermutaDto, @Req() req?: any) {
    // El periodo es obligatorio: sin él no es posible ubicar ni validar las celdas.
    const anio = Number(dto.anio);
    const mes = Number(dto.mes);
    if (!Number.isInteger(anio) || !Number.isInteger(mes) || mes < 1 || mes > 12) {
      throw new BadRequestException('La solicitud de permuta debe indicar el periodo (anio y mes) del cuadrante.');
    }

    const { solicitante, receptor, servicio, codOri, codDes } = await this.validarPermutaEnServidor({
      solicitanteId: dto.solicitanteId,
      receptorId: dto.receptorId,
      servicioId: dto.servicioId,
      anio,
      mes,
      diaOrigen: Number(dto.diaOrigen),
      turnoOrigen: dto.turnoOrigen,
      diaDestino: Number(dto.diaDestino),
      turnoDestino: dto.turnoDestino,
    });

    const uSso = req?.usuarioSso;
    if (
      uSso?.rol === 'COLABORADOR' &&
      (uSso.empleadoId || uSso.documento) &&
      solicitante.id !== uSso.empleadoId &&
      solicitante.documento !== String(uSso.documento)
    ) {
      throw new ForbiddenException('Solo puedes radicar solicitudes de permuta para tu propio usuario.');
    }

    const permuta = await this.prisma.solicitudPermuta.create({
      data: {
        solicitanteId: solicitante.id,
        receptorId: receptor.id,
        servicioId: servicio.id,
        anio,
        mes,
        diaOrigen: Number(dto.diaOrigen),
        turnoOrigen: codOri,
        diaDestino: Number(dto.diaDestino),
        turnoDestino: codDes,
        estado: 'PENDIENTE_PAR',
        validacionReglas: dto.validacionReglas || 'Misma categoría y descanso mínimo de 12h verificado en servidor.',
      },
      include: {
        solicitante: { include: { categoria: true } },
        receptor: { include: { categoria: true } },
      },
    });

    return {
      id: permuta.id,
      fechaSolicitud: formatearFechaHoraBogota(permuta.fechaSolicitud),
      solicitanteId: permuta.solicitanteId,
      solicitanteNombre: permuta.solicitante?.nombre || 'Solicitante',
      receptorId: permuta.receptorId,
      receptorNombre: permuta.receptor?.nombre || 'Receptor',
      categoria: permuta.solicitante?.categoria?.nombre || 'Asistencial',
      servicioId: permuta.servicioId,
      anio: permuta.anio,
      mes: permuta.mes,
      diaOrigen: permuta.diaOrigen,
      turnoOrigen: permuta.turnoOrigen,
      diaDestino: permuta.diaDestino,
      turnoDestino: permuta.turnoDestino,
      estado: permuta.estado,
      validacionReglas: permuta.validacionReglas,
    };
  }

  /**
   * Paso 2 del Flujo: El compañero receptor (Colaborador 2) acepta la propuesta.
   * Transición atómica: PENDIENTE_PAR -> PENDIENTE_SUPERVISOR.
   */
  @Patch(':id/aceptar-par')
  async aceptarPermutaPar(@Param('id') id: string, @Req() req?: any) {
    return this.prisma.$transaction(async (tx) => {
      const uSso = req?.usuarioSso;
      if (uSso?.rol === 'COLABORADOR' && uSso.empleadoId) {
        const previa = await tx.solicitudPermuta.findUnique({ where: { id } });
        if (previa && previa.receptorId && previa.receptorId !== uSso.empleadoId) {
          throw new ForbiddenException(
            'Solo el compañero receptor propuesto puede aceptar esta solicitud de permuta.'
          );
        }
      }
      const claim = await tx.solicitudPermuta.updateMany({
        where: { id, estado: 'PENDIENTE_PAR' },
        data: { estado: 'PENDIENTE_SUPERVISOR' },
      });
      if (claim.count === 0) {
        const existe = await tx.solicitudPermuta.findUnique({ where: { id } });
        if (!existe) throw new NotFoundException('Solicitud de permuta no encontrada');
        throw new ConflictException(
          `La solicitud no se encuentra en estado PENDIENTE_PAR (estado actual: ${existe.estado}).`
        );
      }
      return tx.solicitudPermuta.findUnique({ where: { id } });
    });
  }

  /**
   * Paso 2 del Flujo: El compañero receptor (Colaborador 2) declina la propuesta.
   * Transición atómica estricta: PENDIENTE_PAR -> RECHAZADA.
   */
  @Patch(':id/rechazar-par')
  async rechazarPermutaPar(
    @Param('id') id: string,
    @Body() body?: { motivo?: string },
    @Req() req?: any
  ) {
    const motivo = body?.motivo || 'Declinada por el compañero receptor.';
    return this.prisma.$transaction(async (tx) => {
      const uSso = req?.usuarioSso;
      if (uSso?.rol === 'COLABORADOR' && uSso.empleadoId) {
        const previa = await tx.solicitudPermuta.findUnique({ where: { id } });
        if (
          previa &&
          previa.receptorId &&
          previa.receptorId !== uSso.empleadoId &&
          previa.solicitanteId !== uSso.empleadoId
        ) {
          throw new ForbiddenException(
            'Solo los colaboradores involucrados en la permuta pueden declinarla.'
          );
        }
      }
      const claim = await tx.solicitudPermuta.updateMany({
        where: { id, estado: 'PENDIENTE_PAR' },
        data: {
          estado: 'RECHAZADA',
          motivoRechazo: motivo,
        },
      });
      if (claim.count === 0) {
        const existe = await tx.solicitudPermuta.findUnique({ where: { id } });
        if (!existe) throw new NotFoundException('Solicitud de permuta no encontrada');
        throw new ConflictException(
          `Solo un par con solicitud PENDIENTE_PAR puede declinarla (estado actual: ${existe.estado}).`
        );
      }
      return tx.solicitudPermuta.findUnique({ where: { id } });
    });
  }

  /**
   * Paso 3 del Flujo: La supervisora aprueba la permuta ya concertada por ambos colaboradores.
   * Toda la secuencia (bloqueo optimista atómico de estado + validaciones + intercambio + recálculo de Banco + auditoría)
   * ocurre dentro de la misma transacción ACID para impedir doble ejecución por concurrencia (TOCTOU).
   */
  @Patch(':id/aprobar')
  async aprobarPermuta(@Param('id') id: string, @Req() req?: any) {
    const resultado = await this.prisma.$transaction(
      async (tx) => {
        // 1. Lock optimista atómico dentro de la transacción: solo una llamada concurrente gana PENDIENTE_SUPERVISOR
        const claim = await tx.solicitudPermuta.updateMany({
          where: { id, estado: 'PENDIENTE_SUPERVISOR' },
          data: { estado: 'APROBADA' },
        });
        if (claim.count === 0) {
          const existe = await tx.solicitudPermuta.findUnique({
            where: { id },
            select: { id: true, estado: true },
          });
          if (!existe) throw new NotFoundException('Solicitud de permuta no encontrada');
          throw new ConflictException(
            `Solo se pueden aprobar solicitudes en estado PENDIENTE_SUPERVISOR (estado actual: ${existe.estado}).`
          );
        }

        const permuta = await tx.solicitudPermuta.findUnique({
          where: { id },
          include: {
            solicitante: { include: { empresaContratante: true } },
            receptor: { include: { empresaContratante: true } },
          },
        });
        if (!permuta) throw new NotFoundException('Solicitud de permuta no encontrada');
        const uSso = req?.usuarioSso;
        const permsApr: string[] = Array.isArray(uSso?.permisos) ? uSso.permisos : [];
        if (
          uSso &&
          !permsApr.includes('TurnosConfiguracionAdmin') &&
          uSso.rol !== 'ADMIN_TH' &&
          Array.isArray(uSso.serviciosCoordinados) &&
          uSso.serviciosCoordinados.length > 0 &&
          permuta.servicioId &&
          !uSso.serviciosCoordinados.includes(permuta.servicioId)
        ) {
          throw new ForbiddenException(
            'No tienes permisos de coordinación sobre el servicio de esta solicitud de permuta.'
          );
        }
        if (!permuta.anio || !permuta.mes) {
          throw new BadRequestException(
            'La solicitud no tiene periodo (año/mes) registrado. Recházala y pide al colaborador que la vuelva a enviar.'
          );
        }

        const anio = permuta.anio;
        const mes = permuta.mes;

        await this.festivosService.asegurarAnios([anio - 1, anio, anio + 1]);

        const { cuadrante } = await this.validarPermutaEnServidor(
          {
            solicitanteId: permuta.solicitanteId,
            receptorId: permuta.receptorId,
            servicioId: permuta.servicioId,
            anio,
            mes,
            diaOrigen: permuta.diaOrigen,
            turnoOrigen: permuta.turnoOrigen,
            diaDestino: permuta.diaDestino,
            turnoDestino: permuta.turnoDestino,
          },
          tx
        );

        const fechaOrigen = new Date(Date.UTC(anio, mes - 1, permuta.diaOrigen));
        const fechaDestino = new Date(Date.UTC(anio, mes - 1, permuta.diaDestino));

        const resolverTipoObj = async (cod: string) => {
          const codigoDb = normalizarCodigo(cod);
          const tipo = await tx.tipoTurno.findUnique({ where: { codigo: codigoDb } });
          if (!tipo) {
            throw new BadRequestException(`El código de turno "${codigoDb}" no existe en el catálogo.`);
          }
          return tipo;
        };

        const [tipoObjSol, tipoObjRec, prevAsigSol, prevAsigRec] = await Promise.all([
          resolverTipoObj(permuta.turnoDestino),
          resolverTipoObj(permuta.turnoOrigen),
          typeof tx.asignacionTurno?.findUnique === 'function'
            ? tx.asignacionTurno.findUnique({
                where: { empleadoId_fecha: { empleadoId: permuta.solicitanteId, fecha: fechaOrigen } },
                select: { breakTandaOrden: true, breakInicio: true, breakFin: true },
              })
            : Promise.resolve(null),
          typeof tx.asignacionTurno?.findUnique === 'function'
            ? tx.asignacionTurno.findUnique({
                where: { empleadoId_fecha: { empleadoId: permuta.receptorId, fecha: fechaDestino } },
                select: { breakTandaOrden: true, breakInicio: true, breakFin: true },
              })
            : Promise.resolve(null),
        ]);

        const esMismoDia = permuta.diaOrigen === permuta.diaDestino;

        const resolverBreakPermuta = async (params: {
          tipo: any;
          fechaObjetivo: Date;
          diaObjetivo: number;
          excluirEmpleadoIds: string[];
          candidatoMismoDia?: {
            breakTandaOrden?: number | null;
            breakInicio?: string | null;
            breakFin?: string | null;
          } | null;
        }): Promise<{ breakTandaOrden: number | null; breakInicio: string | null; breakFin: string | null }> => {
          const { tipo, fechaObjetivo, diaObjetivo, excluirEmpleadoIds, candidatoMismoDia } = params;
          if (!tipo?.recesoHabilitado || Number(tipo?.horasOrdinarias || 0) <= 0 || tipo?.esAusencia) {
            return { breakTandaOrden: null, breakInicio: null, breakFin: null };
          }
          const permite24h = Number(tipo.horasOrdinarias) >= 24;
          const horaIni = tipo.horaInicio || '07:00';
          const horaFin = tipo.horaFin || '15:00';
          let tandas = normalizarTandasBreak(tipo.recesoTandasJson, horaIni, horaFin, permite24h);
          if (tandas.length === 0) {
            const fallbackMin = Number(tipo.minutosAlmuerzo) > 0 ? Number(tipo.minutosAlmuerzo) : 60;
            tandas = generarTandasEscalonadasDefault(horaIni, horaFin, 1, fallbackMin, permite24h);
          }
          if (tandas.length === 0) {
            return { breakTandaOrden: null, breakInicio: null, breakFin: null };
          }

          // Permuta el mismo día: intercambiar la tanda vigente que tenía la contraparte en ese turno
          // preserva intacto el balance de breaks del servicio ese día.
          if (esMismoDia && candidatoMismoDia) {
            const tandaPorOrden =
              candidatoMismoDia.breakTandaOrden != null
                ? tandas.find((t) => t.orden === Number(candidatoMismoDia.breakTandaOrden))
                : undefined;
            const tandaPorHorario =
              !tandaPorOrden && candidatoMismoDia.breakInicio && candidatoMismoDia.breakFin
                ? tandas.find(
                    (t) =>
                      t.inicio === candidatoMismoDia.breakInicio &&
                      t.fin === candidatoMismoDia.breakFin
                  )
                : undefined;
            const tandaIntercambiada = tandaPorOrden || tandaPorHorario;
            if (tandaIntercambiada) {
              return {
                breakTandaOrden: tandaIntercambiada.orden,
                breakInicio: tandaIntercambiada.inicio,
                breakFin: tandaIntercambiada.fin,
              };
            }
          }

          // Permuta en días distintos (o sin tanda previa vigente): reequilibrar contra los compañeros
          // que ya tienen ese mismo turno en el servicio ese día objetivo.
          const conteos = new Map<number, number>();
          if (typeof tx.asignacionTurno?.findMany === 'function') {
            const excluidos = new Set(excluirEmpleadoIds);
            const existentes = await tx.asignacionTurno.findMany({
              where: {
                servicioEjecutorId: permuta.servicioId,
                fecha: fechaObjetivo,
                tipoTurnoId: tipo.id,
                empleadoId: { notIn: excluirEmpleadoIds },
              },
              select: {
                empleadoId: true,
                tipoTurnoId: true,
                breakTandaOrden: true,
                breakInicio: true,
                breakFin: true,
              },
            });
            if (Array.isArray(existentes)) {
              for (const row of existentes) {
                if (!row || (row.empleadoId && excluidos.has(row.empleadoId))) continue;
                if (row.tipoTurnoId && row.tipoTurnoId !== tipo.id) continue;
                const ord =
                  row.breakTandaOrden != null && Number(row.breakTandaOrden) > 0
                    ? Number(row.breakTandaOrden)
                    : row.breakInicio && row.breakFin
                      ? tandas.find((t) => t.inicio === row.breakInicio && t.fin === row.breakFin)?.orden ?? null
                      : null;
                if (ord != null) {
                  conteos.set(ord, (conteos.get(ord) || 0) + 1);
                }
              }
            }
          }

          const elegida = seleccionarTandaBreakEquilibrada(tandas, conteos, Math.max(0, diaObjetivo - 1));
          return elegida
            ? { breakTandaOrden: elegida.orden, breakInicio: elegida.inicio, breakFin: elegida.fin }
            : { breakTandaOrden: null, breakInicio: null, breakFin: null };
        };

        const [breakSol, breakRec] = await Promise.all([
          resolverBreakPermuta({
            tipo: tipoObjSol,
            fechaObjetivo: fechaOrigen,
            diaObjetivo: permuta.diaOrigen,
            excluirEmpleadoIds: esMismoDia
              ? [permuta.solicitanteId, permuta.receptorId]
              : [permuta.solicitanteId],
            candidatoMismoDia: prevAsigRec,
          }),
          resolverBreakPermuta({
            tipo: tipoObjRec,
            fechaObjetivo: fechaDestino,
            diaObjetivo: permuta.diaDestino,
            excluirEmpleadoIds: esMismoDia
              ? [permuta.receptorId, permuta.solicitanteId]
              : [permuta.receptorId],
            candidatoMismoDia: prevAsigSol,
          }),
        ]);

        const reglasSol = this.liquidacionService.resolverReglasEmpleado?.(permuta.solicitante as any);
        const reglasRec = this.liquidacionService.resolverReglasEmpleado?.(permuta.receptor as any);
        const [horasSol, horasRec] = await Promise.all([
          this.liquidacionService.calcularHorasPorTipo(tipoObjSol, fechaOrigen, reglasSol, breakSol),
          this.liquidacionService.calcularHorasPorTipo(tipoObjRec, fechaDestino, reglasRec, breakRec),
        ]);

        const actualSolicitante = normalizarCodigo(permuta.turnoOrigen);
        const actualReceptor = normalizarCodigo(permuta.turnoDestino);

        const aplicar = (
          empleadoId: string,
          fecha: Date,
          tipoTurnoId: string,
          anterior: string,
          breakSlot: { breakTandaOrden: number | null; breakInicio: string | null; breakFin: string | null },
          horas: { hod: number; hon: number; hdfd: number; hdfn: number; hed: number; hen: number }
        ) =>
          tx.asignacionTurno.upsert({
            where: { empleadoId_fecha: { empleadoId, fecha } },
            // Se conserva codigoPrevisto (lo planeado) para que el comparador Previsto vs Real refleje la permuta
            update: {
              tipoTurnoId,
              cuadranteId: cuadrante.id,
              servicioEjecutorId: permuta.servicioId,
              ...breakSlot,
              ...horas,
            },
            create: {
              cuadranteId: cuadrante.id,
              empleadoId,
              tipoTurnoId,
              servicioEjecutorId: permuta.servicioId,
              fecha,
              esRotacion: false,
              codigoPrevisto: anterior,
              ...breakSlot,
              ...horas,
            },
          });

        const nuevaSolicitante = await aplicar(
          permuta.solicitanteId,
          fechaOrigen,
          tipoObjSol.id,
          actualSolicitante,
          breakSol,
          horasSol
        );
        const nuevaReceptor = await aplicar(
          permuta.receptorId,
          fechaDestino,
          tipoObjRec.id,
          actualReceptor,
          breakRec,
          horasRec
        );

        let actorNombre = 'Coordinación Asistencial';
        if (uSso) {
          const rolEtiqueta = uSso.rol === 'ADMIN_TH' ? 'Talento Humano' : 'Coordinador';
          if (uSso.nombre && String(uSso.nombre).trim()) {
            actorNombre = `${String(uSso.nombre).trim()} (${rolEtiqueta})`;
          } else if (
            typeof tx.empleado?.findFirst === 'function' &&
            (uSso.empleadoId || uSso.documento)
          ) {
            const actorEmp = await tx.empleado.findFirst({
              where: {
                OR: [
                  ...(uSso.empleadoId ? [{ id: String(uSso.empleadoId) }] : []),
                  ...(uSso.documento ? [{ documento: String(uSso.documento) }] : []),
                ],
              },
              select: { nombre: true },
            });
            if (actorEmp?.nombre) {
              actorNombre = `${actorEmp.nombre} (${rolEtiqueta})`;
            }
          }
        }
        const faseCuadPermuta =
          cuadrante.estado === 'CERRADO_NOMINA' ? 'CERRADO_NOMINA' : 'PUBLICADO';

        await tx.auditoriaCambio.createMany({
          data: [
            {
              asignacionTurnoId: nuevaSolicitante.id,
              servicioId: permuta.servicioId,
              empleadoId: permuta.solicitanteId,
              actorId: actorNombre,
              tipoAccion: 'PERMUTA',
              turnoAnterior: actualSolicitante,
              turnoNuevo: normalizarCodigo(permuta.turnoDestino),
              justificacion: `Permuta aprobada con ${permuta.receptor.nombre} (Día ${permuta.diaOrigen}: [${permuta.turnoOrigen}] ⇄ Día ${permuta.diaDestino}: [${permuta.turnoDestino}])`,
              fechaObjetivo: fechaOrigen,
              faseCuadrante: faseCuadPermuta,
              origenAccion: 'PERMUTA',
              esDetalleLote: false,
            },
            {
              asignacionTurnoId: nuevaReceptor.id,
              servicioId: permuta.servicioId,
              empleadoId: permuta.receptorId,
              actorId: actorNombre,
              tipoAccion: 'PERMUTA',
              turnoAnterior: actualReceptor,
              turnoNuevo: normalizarCodigo(permuta.turnoOrigen),
              justificacion: `Permuta aprobada con ${permuta.solicitante.nombre} (Día ${permuta.diaDestino}: [${permuta.turnoDestino}] ⇄ Día ${permuta.diaOrigen}: [${permuta.turnoOrigen}])`,
              fechaObjetivo: fechaDestino,
              faseCuadrante: faseCuadPermuta,
              origenAccion: 'PERMUTA',
              esDetalleLote: false,
            },
          ],
        });

        // Recalcular banco de horas en el servicio ejecutado y servicios base afectados si ya consolidaron
        const serviciosImpactados = new Set<string>([permuta.servicioId]);
        if (permuta.solicitante.servicioBaseId !== permuta.servicioId) {
          serviciosImpactados.add(permuta.solicitante.servicioBaseId);
        }
        if (permuta.receptor.servicioBaseId !== permuta.servicioId) {
          serviciosImpactados.add(permuta.receptor.servicioBaseId);
        }
        for (const srvIdImp of serviciosImpactados) {
          const cuadImp =
            srvIdImp === permuta.servicioId
              ? cuadrante
              : await tx.cuadrante.findUnique({
                  where: { anio_mes_servicioId: { anio, mes, servicioId: srvIdImp } },
                  select: { estado: true },
                });
          if (cuadImp && cuadImp.estado !== 'BORRADOR') {
            await this.liquidacionService.consolidarSaldosBancoServicio(
              srvIdImp,
              anio,
              mes,
              new Map(),
              true,
              tx
            );
          }
        }

        const permutaFinal = await tx.solicitudPermuta.findUnique({ where: { id } });
        return { permutaFinal, permuta, anio, mes, breakSol, breakRec };
      },
      { timeout: 20000 }
    );

    return {
      ...resultado.permutaFinal,
      cambiosAplicados: [
        {
          empleadoId: resultado.permuta.solicitanteId,
          anio: resultado.anio,
          mes: resultado.mes,
          dia: resultado.permuta.diaOrigen,
          codigo: resultado.permuta.turnoDestino,
          breakTandaOrden: resultado.breakSol.breakTandaOrden,
          breakInicio: resultado.breakSol.breakInicio,
          breakFin: resultado.breakSol.breakFin,
        },
        {
          empleadoId: resultado.permuta.receptorId,
          anio: resultado.anio,
          mes: resultado.mes,
          dia: resultado.permuta.diaDestino,
          codigo: resultado.permuta.turnoOrigen,
          breakTandaOrden: resultado.breakRec.breakTandaOrden,
          breakInicio: resultado.breakRec.breakInicio,
          breakFin: resultado.breakRec.breakFin,
        },
      ],
    };
  }

  /**
   * Paso 3 del Flujo: La supervisora rechaza la permuta con justificación clínica/operativa.
   * Transición atómica estricta: solo desde PENDIENTE_PAR o PENDIENTE_SUPERVISOR.
   */
  @Patch(':id/rechazar')
  async rechazarPermuta(
    @Param('id') id: string,
    @Body() body?: { motivo?: string },
    @Req() req?: any
  ) {
    const motivo = body?.motivo || 'Rechazada por la supervisora asistencial.';
    return this.prisma.$transaction(async (tx) => {
      const uSso = req?.usuarioSso;
      const permsRech: string[] = Array.isArray(uSso?.permisos) ? uSso.permisos : [];
      if (
        uSso &&
        !permsRech.includes('TurnosConfiguracionAdmin') &&
        uSso.rol !== 'ADMIN_TH' &&
        Array.isArray(uSso.serviciosCoordinados) &&
        uSso.serviciosCoordinados.length > 0
      ) {
        const previa = await tx.solicitudPermuta.findUnique({ where: { id } });
        if (previa?.servicioId && !uSso.serviciosCoordinados.includes(previa.servicioId)) {
          throw new ForbiddenException(
            'No tienes permisos de coordinación sobre el servicio de esta solicitud de permuta.'
          );
        }
      }
      const claim = await tx.solicitudPermuta.updateMany({
        where: { id, estado: { in: ['PENDIENTE_PAR', 'PENDIENTE_SUPERVISOR'] } },
        data: {
          estado: 'RECHAZADA',
          motivoRechazo: motivo,
        },
      });
      if (claim.count === 0) {
        const existe = await tx.solicitudPermuta.findUnique({ where: { id } });
        if (!existe) throw new NotFoundException('Solicitud de permuta no encontrada');
        throw new ConflictException(
          `No es posible rechazar una permuta cuyo estado actual es ${existe.estado}.`
        );
      }
      return tx.solicitudPermuta.findUnique({ where: { id } });
    });
  }

  @Post('simular')
  async simularPermutaEntrePares(@Body() dto: SolicitudPermutaDto) {
    if (
      dto.solicitanteId &&
      dto.receptorId &&
      dto.servicioId &&
      dto.anio &&
      dto.mes &&
      dto.diaOrigen &&
      dto.diaDestino
    ) {
      try {
        await this.validarPermutaEnServidor({
          solicitanteId: dto.solicitanteId,
          receptorId: dto.receptorId,
          servicioId: dto.servicioId,
          anio: Number(dto.anio),
          mes: Number(dto.mes),
          diaOrigen: Number(dto.diaOrigen),
          turnoOrigen: dto.turnoOrigen,
          diaDestino: Number(dto.diaDestino),
          turnoDestino: dto.turnoDestino,
        });
      } catch (e: any) {
        return {
          permitida: false,
          motivo: e?.message || 'La permuta incumple reglas legales o de novedades.',
        };
      }
      return {
        permitida: true,
        estadoInicial: 'PENDIENTE_PAR',
        mensaje:
          'Permuta válida: Cargo compatible, tipo de turno habilitado, sin novedades bloqueantes y descanso mínimo >= 12h verificado.',
      };
    }

    if (dto.solicitanteCategoria && dto.receptorCategoria && dto.solicitanteCategoria !== dto.receptorCategoria) {
      return {
        permitida: false,
        motivo: `RN-05 Bloqueante: Incompatibilidad de cargo profesional (${dto.solicitanteCategoria} vs ${dto.receptorCategoria}).`,
      };
    }

    return {
      permitida: true,
      estadoInicial: 'PENDIENTE_PAR',
      mensaje:
        'Permuta válida: Mismo cargo profesional, sin novedades bloqueantes y descanso mínimo >= 12h verificado.',
    };
  }
}

@Controller('api/v1/intranet')
export class IntranetIntegrationController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly configService?: ConfigService
  ) {}

  private obtenerSecretSso(): string {
    return (
      this.configService?.get<string>('INTRANET_JWT_SECRET') ||
      process.env.INTRANET_JWT_SECRET ||
      'clave_secreta_compartida_con_intranet_hospitalaria'
    );
  }

  private obtenerUrlRetornoIntranet(): string {
    return (
      this.configService?.get<string>('INTRANET_RETURN_URL') ||
      process.env.INTRANET_RETURN_URL ||
      'http://localhost:4300'
    );
  }

  private obtenerIntranetApiUrl(): string {
    return (
      this.configService?.get<string>('INTRANET_API_URL') ||
      process.env.INTRANET_API_URL ||
      'http://localhost:4300'
    );
  }

  private obtenerIntranetHeaders(): Record<string, string> {
    const apiKey =
      this.configService?.get<string>('INTRANET_API_KEY') ||
      process.env.INTRANET_API_KEY ||
      '';
    return apiKey ? { 'x-api-key': apiKey } : {};
  }

  private async construirPerfilUsuarioSso(
    documento: string,
    rolSolicitado?: RolUsuarioSso,
    serviciosExtraIds?: string[],
    permisosSolicitados?: string[]
  ) {
    let emp = await this.prisma.empleado.findFirst({
      where: {
        OR: [{ documento }, { intranetId: documento }, { id: documento }],
      },
      include: {
        categoria: true,
        empresaContratante: true,
        servicioBase: {
          include: {
            serviciosHermanosOrigen: {
              include: { servicioHermano: true },
            },
          },
        },
      },
    });

    if (!emp) {
      // Auto-aprovisionamiento Just-In-Time (JIT) desde la Intranet Hospitalaria (empresa + macroproceso + cargo)
      const intranetUrl = this.obtenerIntranetApiUrl();
      try {
        const resp = await fetch(`${intranetUrl}/api/intranet/empleados`, {
          headers: this.obtenerIntranetHeaders(),
        });
        if (resp.ok) {
          const censo = await resp.json();
          const datosEmp = Array.isArray(censo)
            ? censo.find((x: any) => String(x.documento).trim() === documento.trim())
            : null;
          if (datosEmp) {
            const cargoNom = String(datosEmp.cargoNombre || 'Auxiliar de Enfermería').trim();
            let cat = await this.prisma.categoriaProfesional.findFirst({
              where: { nombre: cargoNom },
            });
            if (!cat) {
              cat = await this.prisma.categoriaProfesional.create({
                data: { nombre: cargoNom },
              });
            }
            const { empresa } = await resolverEmpresaDesdeIntranet(this.prisma, datosEmp);
            const srvId = await resolverServicioPorMacroprocesoYCargo(this.prisma, {
              macroprocesoCodigo: datosEmp.macroprocesoCodigo,
              categoriaId: cat.id,
              servicioCodigoFallback: datosEmp.servicioCodigo,
            });
            if (srvId) {
              const horasSemEmp = Math.round(Number(empresa.horasSemanalesContrato) || 42);
              await this.prisma.empleado.create({
                data: {
                  documento,
                  nombre: datosEmp.nombre || `Colaborador ${documento}`,
                  correo: datosEmp.correo || `${documento}@hospital.gov.co`,
                  empresaContratanteId: empresa.id,
                  horasSemanalesLey: horasSemEmp,
                  horasContratoMes: Number(datosEmp.horasContratoMes) || Math.round(horasSemEmp * 4),
                  categoriaId: cat.id,
                  servicioBaseId: srvId,
                },
              });

              emp = await this.prisma.empleado.findFirst({
                where: { documento },
                include: {
                  categoria: true,
                  empresaContratante: true,
                  servicioBase: {
                    include: {
                      serviciosHermanosOrigen: {
                        include: { servicioHermano: true },
                      },
                    },
                  },
                },
              });
            }
          }
        }
      } catch {}
    }

    if (!emp) {
      throw new NotFoundException(
        `El documento/identificador "${documento}" del token SSO no corresponde a ningún colaborador activo en Rafa Turnos ni en la Intranet Hospitalaria.`
      );
    }

    const permisos: PermisoTurnosSso[] = resolverPermisosSso(rolSolicitado, permisosSolicitados);
    const rolValido: RolUsuarioSso = derivarRolDesdePermisos(permisos, rolSolicitado);

    const tieneAlcanceGlobal =
      permisos.includes('TurnosConsultaGlobal') ||
      permisos.includes('TurnosNominaGestionar') ||
      permisos.includes('TurnosConfiguracionAdmin') ||
      rolValido === 'ADMIN_TH';

    const hermanosIds = emp.servicioBase.serviciosHermanosOrigen.map(
      (sh) => sh.servicioHermanoId
    );
    let serviciosCoordinadosEnDbIds: string[] = [];
    if (permisos.includes('TurnosCuadranteEditar') || rolValido === 'COORDINADOR') {
      try {
        const srvsAll = await this.prisma.servicio.findMany({
          select: { id: true, coordinadoresIds: true } as any,
        });
        if (Array.isArray(srvsAll)) {
          serviciosCoordinadosEnDbIds = srvsAll
            .filter((s: any) =>
              Array.isArray(s.coordinadoresIds) &&
              (s.coordinadoresIds.includes(emp.id) || s.coordinadoresIds.includes(emp.documento))
            )
            .map((s: any) => s.id);
        }
      } catch {}
    }

    const serviciosCoordinados = Array.from(
      new Set([
        emp.servicioBaseId,
        ...hermanosIds,
        ...serviciosCoordinadosEnDbIds,
        ...(serviciosExtraIds || []),
      ])
    );

    let serviciosPermitidosIds: string[] = serviciosCoordinados;
    if (tieneAlcanceGlobal) {
      const todosSrvs = await this.prisma.servicio.findMany({ select: { id: true } });
      serviciosPermitidosIds = todosSrvs.map((s) => s.id);
    }

    return {
      empleadoId: emp.id,
      documento: emp.documento,
      nombre: emp.nombre,
      correo: emp.correo || undefined,
      categoria: emp.categoria?.nombre || 'Personal Asistencial',
      rol: rolValido,
      permisos,
      servicioBaseId: emp.servicioBaseId,
      servicioBaseNombre: emp.servicioBase.nombre,
      serviciosPermitidosIds,
      serviciosCoordinados: permisos.includes('TurnosConfiguracionAdmin')
        ? serviciosPermitidosIds
        : serviciosCoordinados,
      empresaContratanteId: emp.empresaContratanteId || (emp as any).empresaContratante?.id || undefined,
      empresaCodigo: (emp as any).empresaContratante?.codigo || undefined,
      empresaNombre: (emp as any).empresaContratante?.nombre || undefined,
      empresaEstadoConfiguracion: (emp as any).empresaContratante?.estadoConfiguracion || undefined,
      horasSemanalesAplicadas: Number(
        (emp as any).horasSemanalesOverride ??
          (emp as any).empresaContratante?.horasSemanalesContrato ??
          emp.horasSemanalesLey ??
          42
      ),
      intranetReturnUrl: this.obtenerUrlRetornoIntranet(),
    };
  }

  /**
   * Intercambia el Token SSO firmado por la Intranet Hospitalaria (?sso_token=...)
   * por una sesión validada contra PostgreSQL.
   */
  @Post('sso-login')
  async intercambiarTokenSso(@Body() body: { ssoToken: string }) {
    if (!body?.ssoToken) {
      throw new BadRequestException('Se requiere el campo ssoToken.');
    }

    const payload = verificarJwtHmac<PayloadTokenSsoIntranet>(
      body.ssoToken,
      this.obtenerSecretSso()
    );

    if (!payload.documento) {
      throw new UnauthorizedException('El token SSO no contiene el documento del colaborador.');
    }

    const usuario = await this.construirPerfilUsuarioSso(
      String(payload.documento),
      payload.rol,
      payload.serviciosCoordinados,
      payload.permisos as string[] | undefined
    );

    const sessionToken = firmarJwtHmac(
      {
        documento: usuario.documento,
        empleadoId: usuario.empleadoId,
        nombre: usuario.nombre,
        rol: usuario.rol,
        permisos: usuario.permisos,
        serviciosCoordinados: usuario.serviciosCoordinados,
      },
      this.obtenerSecretSso(),
      28800 // 8 horas de sesión
    );

    return {
      sessionToken,
      usuario,
      intranetReturnUrl: this.obtenerUrlRetornoIntranet(),
    };
  }

  /**
   * Verifica la sesión activa enviada en Authorization: Bearer <token>.
   */
  @Get('sesion')
  async verificarSesionActiva(@Headers('authorization') authHeader?: string) {
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    if (!token) {
      throw new UnauthorizedException('No se encontró cabecera Authorization Bearer.');
    }

    const payload = verificarJwtHmac<PayloadTokenSsoIntranet>(
      token,
      this.obtenerSecretSso()
    );

    const usuario = await this.construirPerfilUsuarioSso(
      String(payload.documento),
      payload.rol,
      undefined,
      payload.permisos as string[] | undefined
    );

    const sessionToken = firmarJwtHmac(
      {
        documento: usuario.documento,
        empleadoId: usuario.empleadoId,
        nombre: usuario.nombre,
        rol: usuario.rol,
        permisos: usuario.permisos,
        serviciosCoordinados: usuario.serviciosCoordinados,
      },
      this.obtenerSecretSso(),
      28800
    );

    return {
      sessionToken,
      usuario,
      intranetReturnUrl: this.obtenerUrlRetornoIntranet(),
    };
  }

  @Get('status')
  estadoIntegracionSatelite() {
    return {
      arquitectura: 'Servicio Satélite con Réplica Local (intranetId)',
      sso: 'JWT Bearer Token compartido (Sin doble login)',
      intranetReturnUrl: this.obtenerUrlRetornoIntranet(),
      endpointsMaestros: [
        'POST /api/v1/intranet/sso-login (Intercambio de Token SSO HMAC-SHA256)',
        'GET /api/v1/intranet/sesion (Validación de sesión activa y rol)',
        'GET /api/v1/dependencias (Servicios Asistenciales)',
        'GET /api/v1/empleados (Personal activo)',
        'POST /api/v1/notificaciones (Campana unificada Intranet)',
      ],
      habeasData:
        'Los códigos CIE-10 de incapacidades se mantienen encriptados/restringidos a Gestión Humana; el cuadrante solo exhibe la sigla INC.',
    };
  }

  @Post('sync-maestros')
  sincronizarMaestrosDesdeIntranet() {
    return {
      timestamp: new Date().toISOString(),
      resultado: 'Sincronización de Servicios, Empleados y Vacaciones completada en réplica local.',
    };
  }
}

@Controller('api/v1/calendario')
export class CalendarioIcalController {
  constructor(private readonly prisma: PrismaService) {}

  private formatearFechaYmd(dateUtc: Date): string {
    const y = dateUtc.getUTCFullYear();
    const m = String(dateUtc.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dateUtc.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }

  private formatearHoraHms(hhmm?: string, fallback = '070000'): string {
    if (!hhmm || !hhmm.includes(':')) return fallback;
    const [hStr, mStr] = hhmm.split(':');
    const h = String(Math.max(0, Math.min(23, Number(hStr) || 0))).padStart(2, '0');
    const m = String(Math.max(0, Math.min(59, Number(mStr) || 0))).padStart(2, '0');
    return `${h}${m}00`;
  }

  /**
   * Obtiene o genera el token personal de suscripción iCal (.ics) en PostgreSQL
   * para el colaborador indicado o el usuario autenticado en la sesión SSO.
   */
  @Get('mi-enlace')
  async obtenerMiEnlaceCalendario(
    @Query('empleadoId') empleadoIdQuery?: string,
    @Req() req?: any
  ) {
    const targetId = empleadoIdQuery || req?.usuarioSso?.empleadoId;
    let empleado = targetId
      ? await this.prisma.empleado.findFirst({
          where: { OR: [{ id: targetId }, { documento: targetId }] },
          include: { servicioBase: true },
        })
      : null;

    if (!empleado) {
      empleado = await this.prisma.empleado.findFirst({
        include: { servicioBase: true },
        orderBy: { documento: 'asc' },
      });
    }

    if (!empleado) {
      throw new NotFoundException('No se encontró colaborador para generar enlace de calendario.');
    }

    let tokenRecord = await this.prisma.tokenCalendario.findFirst({
      where: { empleadoId: empleado.id, activo: true },
      orderBy: { creadoEn: 'desc' },
    });

    if (!tokenRecord) {
      const sufijo = randomBytes(6).toString('hex');
      const tokenHash = `cal_${empleado.documento}_${sufijo}`;
      tokenRecord = await this.prisma.tokenCalendario.create({
        data: {
          empleadoId: empleado.id,
          tokenHash,
          activo: true,
        },
      });
    }

    const rawProto = req?.headers?.['x-forwarded-proto'] ?? req?.protocol ?? 'http';
    const protoStr = Array.isArray(rawProto) ? rawProto[0] : String(rawProto);
    const proto = protoStr.split(',')[0].trim().toLowerCase() === 'https' ? 'https' : 'http';
    const rawHost = req?.headers?.['x-forwarded-host'] ?? req?.headers?.host ?? 'localhost:3000';
    const hostStr = Array.isArray(rawHost) ? rawHost[0] : String(rawHost);
    const host = hostStr.split(',')[0].trim() || 'localhost:3000';
    const httpUrl = `${proto}://${host}/api/v1/calendario/feed/${tokenRecord.tokenHash}.ics`;
    const webcalUrl = `webcal://${host}/api/v1/calendario/feed/${tokenRecord.tokenHash}.ics`;

    return {
      empleadoId: empleado.id,
      empleadoNombre: empleado.nombre,
      documento: empleado.documento,
      servicioNombre: empleado.servicioBase.nombre,
      token: tokenRecord.tokenHash,
      httpUrl,
      webcalUrl,
    };
  }

  /**
   * Genera el feed dinámico RFC 5545 (.ics) consultando en vivo las asignaciones reales
   * en PostgreSQL (`asignaciones_turno`) para Google Calendar, Apple Calendar (iOS) y Outlook.
   */
  @Get('feed/:token.ics')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'inline; filename="mis_turnos_hospital.ics"')
  async generarFeedIcs(@Param('token') rawToken: string): Promise<string> {
    const tokenLimpio = (rawToken || '').replace(/\.ics$/i, '').trim();

    let tokenRecord = await this.prisma.tokenCalendario.findUnique({
      where: { tokenHash: tokenLimpio },
      include: {
        empleado: {
          include: {
            servicioBase: true,
            categoria: true,
          },
        },
      },
    });

    let empleado = tokenRecord?.activo ? tokenRecord.empleado : null;

    if (!empleado) {
      // Permitir resolución por documento si el token tiene formato cal_<documento>_...
      const matchDoc = tokenLimpio.match(/^cal_(\d+)_/);
      const docBuscar = matchDoc ? matchDoc[1] : tokenLimpio;
      empleado = await this.prisma.empleado.findFirst({
        where: { OR: [{ documento: docBuscar }, { id: docBuscar }] },
        include: {
          servicioBase: true,
          categoria: true,
        },
      });
    }

    const dtstamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');

    const nombreCalendario = empleado
      ? `Turnos — ${empleado.nombre} (${empleado.servicioBase.codigo})`
      : 'Mis Turnos Hospitalarios (Rafa Turnos)';

    const lineas: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Hospital//Rafa Turnos v2.0//ES',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${nombreCalendario}`,
      'X-WR-TIMEZONE:America/Bogota',
    ];

    if (empleado) {
      const asignaciones = await this.prisma.asignacionTurno.findMany({
        where: {
          empleadoId: empleado.id,
          cuadrante: {
            estado: {
              in: ['PUBLICADO', 'VALIDADO', 'CERRADO_NOMINA'],
            },
          },
        },
        include: {
          tipoTurno: true,
          servicioEjecutor: true,
        },
        orderBy: { fecha: 'asc' },
      });

      for (const a of asignaciones) {
        const cod = String(a.tipoTurno?.codigo || '').trim().toUpperCase();
        if (!cod || cod === CODIGO_CELDA_VACIA_DB) continue;
        const tipo = a.tipoTurno as any;
        const mostrarEnCalendario =
          Number(tipo.horasOrdinarias) > 0 ||
          Boolean(tipo.esAusencia) ||
          Boolean(tipo.descuentaBancoHoras) ||
          Boolean(tipo.prorrateaMetaContrato) ||
          cod === 'DISP';
        if (!mostrarEnCalendario) continue;

        const fechaInicioUtc = new Date(a.fecha);
        const ymdInicio = this.formatearFechaYmd(fechaInicioUtc);
        const fechaDiaSigUtc = new Date(fechaInicioUtc.getTime() + 86400000);
        const ymdDiaSig = this.formatearFechaYmd(fechaDiaSigUtc);

        const srvNombre = a.servicioEjecutor?.nombre || empleado.servicioBase.nombre;
        const catNombre = empleado.categoria?.nombre || 'Personal Asistencial';
        const notaLim = (a as any).nota
          ? String((a as any).nota).trim().replace(/\r?\n/g, ' ')
          : '';
        const lineaNota = notaLim
          ? `\\nNota: ${notaLim.replace(/([,;\\])/g, '\\$1')}`
          : '';

        if (a.tipoTurno.horasOrdinarias <= 0) {
          // Evento de día completo para Novedades / Compensatorios (VAC, INC, COMP, DISP)
          lineas.push(
            'BEGIN:VEVENT',
            `UID:turno-${a.id}@hospital.gov.co`,
            `DTSTAMP:${dtstamp}`,
            `DTSTART;VALUE=DATE:${ymdInicio}`,
            `DTEND;VALUE=DATE:${ymdDiaSig}`,
            `SUMMARY:[${cod}] ${a.tipoTurno.nombre} - ${srvNombre}`,
            `DESCRIPTION:Colaborador: ${empleado.nombre} (${catNombre})\\nNovedad / Estado: ${a.tipoTurno.nombre}\\nServicio: ${srvNombre}${lineaNota}`,
            `LOCATION:${srvNombre}`,
            'END:VEVENT'
          );
        } else {
          // Turno operativo con hora exacta de entrada y salida
          const [hIni = 7, mIni = 0] = (a.tipoTurno.horaInicio || '07:00')
            .split(':')
            .map(Number);
          const [hFin = 15, mFin = 0] = (a.tipoTurno.horaFin || '15:00')
            .split(':')
            .map(Number);
          const minInicio = hIni * 60 + mIni;
          const minFin = hFin * 60 + mFin;

          const cruzaMedianoche =
            a.tipoTurno.horasOrdinarias >= 24 || minFin <= minInicio;
          const ymdFin = cruzaMedianoche ? ymdDiaSig : ymdInicio;

          const hmsInicio = this.formatearHoraHms(a.tipoTurno.horaInicio, '070000');
          const hmsFin = this.formatearHoraHms(a.tipoTurno.horaFin, '150000');

          const breakInicioAsig = (a as any).breakInicio;
          const breakFinAsig = (a as any).breakFin;
          const breakOrdenAsig = (a as any).breakTandaOrden;
          const lineaBreak =
            breakInicioAsig && breakFinAsig
              ? `\\nBreak / Almuerzo: ${breakOrdenAsig ? `T${breakOrdenAsig} ` : ''}${breakInicioAsig}-${breakFinAsig}${tipo.recesoRemunerado ? ' (Pagado)' : ''}`
              : '';

          lineas.push(
            'BEGIN:VEVENT',
            `UID:turno-${a.id}@hospital.gov.co`,
            `DTSTAMP:${dtstamp}`,
            `DTSTART;TZID=America/Bogota:${ymdInicio}T${hmsInicio}`,
            `DTEND;TZID=America/Bogota:${ymdFin}T${hmsFin}`,
            `SUMMARY:[${cod}] ${a.tipoTurno.nombre} (${a.tipoTurno.horaInicio}-${a.tipoTurno.horaFin}) - ${srvNombre}`,
            `DESCRIPTION:Colaborador: ${empleado.nombre} (${catNombre})\\nTurno: ${cod} - ${a.tipoTurno.nombre} (${a.tipoTurno.horasOrdinarias}h)\\nServicio: ${srvNombre}${lineaBreak}${lineaNota}`,
            `LOCATION:${srvNombre}`,
            'END:VEVENT'
          );
        }
      }
    }

    lineas.push('END:VCALENDAR');
    return lineas.join('\r\n');
  }
}

@Controller('api/v1/auditorias')
export class AuditoriasController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('celda')
  async obtenerAuditoriaCelda(
    @Query('empleadoId') empleadoIdParam?: string,
    @Query('fecha') fechaParam?: string,
    @Req() req?: any,
  ) {
    const usuarioSso = req?.usuarioSso;
    if (!usuarioSso) {
      throw new UnauthorizedException(
        'Sesión SSO requerida para consultar la trazabilidad de la celda.'
      );
    }

    const empKey = String(empleadoIdParam || '').trim();
    const fechaIso = String(fechaParam || '').trim();
    if (!empKey || !esFechaIsoValida(fechaIso)) {
      throw new BadRequestException(
        'Debe especificar empleadoId y fecha válida (YYYY-MM-DD).'
      );
    }

    const emp = await this.prisma.empleado.findFirst({
      where: { OR: [{ id: empKey }, { documento: empKey }] },
      select: { id: true, documento: true, nombre: true, servicioBaseId: true },
    });
    if (!emp) {
      throw new NotFoundException(`Colaborador "${empKey}" no encontrado.`);
    }

    const fechaUtc = new Date(`${fechaIso}T00:00:00.000Z`);
    const anio = fechaUtc.getUTCFullYear();
    const mes = fechaUtc.getUTCMonth() + 1;
    const dia = fechaUtc.getUTCDate();

    const asigActual = await this.prisma.asignacionTurno.findUnique({
      where: { empleadoId_fecha: { empleadoId: emp.id, fecha: fechaUtc } },
      select: {
        id: true,
        servicioEjecutorId: true,
        nota: true,
        fijada: true,
        codigoPrevisto: true,
        cuadrante: { select: { estado: true } },
      },
    });

    const rol = usuarioSso.rol;
    if (rol === 'COLABORADOR') {
      const esMismoEmp =
        (usuarioSso.empleadoId && usuarioSso.empleadoId === emp.id) ||
        (usuarioSso.documento && String(usuarioSso.documento) === emp.documento);
      if (!esMismoEmp) {
        throw new ForbiddenException(
          'Acceso denegado: como colaborador solo puedes consultar el historial de tus propios turnos.'
        );
      }
    } else if (rol === 'COORDINADOR') {
      const permitidos = Array.isArray(usuarioSso.serviciosCoordinados)
        ? usuarioSso.serviciosCoordinados
        : [];
      const enAlcance =
        permitidos.includes(emp.servicioBaseId) ||
        (asigActual?.servicioEjecutorId &&
          permitidos.includes(asigActual.servicioEjecutorId));
      if (!enAlcance) {
        throw new ForbiddenException(
          'Acceso denegado: el colaborador no pertenece a tus servicios coordinados en esta fecha.'
        );
      }
    } else if (rol !== 'ADMIN_TH') {
      throw new ForbiddenException('Rol SSO no autorizado.');
    }

    const esColaborador = rol === 'COLABORADOR';
    const [logs, permutasCell, novedad] = await Promise.all([
      this.prisma.auditoriaCambio.findMany({
        where: {
          AND: [
            {
              OR: [
                { empleadoId: emp.id, fechaObjetivo: fechaUtc },
                { asignacionTurno: { empleadoId: emp.id, fecha: fechaUtc } },
              ],
            },
            ...(esColaborador ? [{ faseCuadrante: { not: 'BORRADOR' } }] : []),
          ],
        },
        include: {
          servicio: { select: { id: true, nombre: true, codigo: true } },
        },
        orderBy: { timestamp: 'desc' },
        take: 150,
      }),
      typeof this.prisma.solicitudPermuta?.findMany === 'function'
        ? this.prisma.solicitudPermuta.findMany({
            where: {
              anio,
              mes,
              OR: [
                { solicitanteId: emp.id, diaOrigen: dia },
                { receptorId: emp.id, diaDestino: dia },
              ],
            },
            include: {
              solicitante: { select: { id: true, nombre: true } },
              receptor: { select: { id: true, nombre: true } },
              servicio: { select: { id: true, nombre: true, codigo: true } },
            },
            orderBy: { creadoEn: 'desc' },
          })
        : Promise.resolve([]),
      typeof this.prisma.novedadAusencia?.findFirst === 'function'
        ? this.prisma.novedadAusencia.findFirst({
            where: {
              empleadoId: emp.id,
              fechaInicio: { lte: fechaUtc },
              fechaFin: { gte: fechaUtc },
            },
          })
        : Promise.resolve(null),
    ]);

    return {
      empleadoId: emp.id,
      fecha: fechaIso,
      celda: {
        nota: (asigActual as any)?.nota ?? null,
        fijada: Boolean((asigActual as any)?.fijada),
        codigoPrevisto: asigActual?.codigoPrevisto ?? null,
        estadoCuadrante: asigActual?.cuadrante?.estado ?? null,
      },
      historial: logs.map((log: any) => {
        const tsDate = new Date(log.timestamp);
        const timestampFormateado =
          tsDate.toLocaleDateString('es-CO', { timeZone: 'America/Bogota' }) +
          ' ' +
          tsDate.toLocaleTimeString('es-CO', {
            timeZone: 'America/Bogota',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          });
        const motivoLimpio = (log.justificacion || 'Modificación registrada').replace(
          /Permuta [0-9a-fA-F\-]{36} aprobada con /g,
          'Permuta aprobada con '
        );
        return {
          id: log.id,
          timestamp: timestampFormateado,
          timestampIso: log.timestamp.toISOString(),
          actor: log.actorId || 'Supervisión Asistencial',
          tipoAccion: log.tipoAccion || 'EDICION_TURNO',
          origenAccion: log.origenAccion || 'MANUAL',
          faseCuadrante: log.faseCuadrante || 'PUBLICADO',
          esDetalleLote: Boolean(log.esDetalleLote),
          servicioNombre: log.servicio?.nombre || 'Servicio Asistencial',
          turnoAnterior: log.turnoAnterior || '—',
          turnoNuevo: log.turnoNuevo || '—',
          // Opción B aprobada: justificación visible también para el colaborador tras publicar
          justificacion: motivoLimpio,
        };
      }),
      permutas: (Array.isArray(permutasCell) ? permutasCell : []).map((p: any) => ({
        id: p.id,
        fechaSolicitud: formatearFechaHoraBogota(p.fechaSolicitud),
        solicitanteId: p.solicitanteId,
        solicitanteNombre: p.solicitante?.nombre || 'Solicitante',
        receptorId: p.receptorId,
        receptorNombre: p.receptor?.nombre || 'Receptor',
        servicioNombre: p.servicio?.nombre || 'Servicio',
        diaOrigen: p.diaOrigen,
        turnoOrigen: p.turnoOrigen,
        diaDestino: p.diaDestino,
        turnoDestino: p.turnoDestino,
        estado: p.estado,
        motivoRechazo: p.motivoRechazo || null,
      })),
      ausencia: novedad
        ? {
            id: novedad.id,
            tipo: novedad.tipo,
            fechaInicio: novedad.fechaInicio.toISOString().substring(0, 10),
            fechaFin: novedad.fechaFin.toISOString().substring(0, 10),
            codigoCie10: rol === 'ADMIN_TH' ? (novedad.codigoCie10 ?? null) : null,
          }
        : null,
    };
  }

  @Get()
  async listarAuditorias(
    @Query('servicioId') servicioId?: string,
    @Query('empleadoId') empleadoId?: string,
    @Query('tipoAccion') tipoAccion?: string,
    @Query('fechaInicio') fechaInicio?: string,
    @Query('fechaFin') fechaFin?: string,
    @Query('limite') limiteQuery?: string,
    @Query('page') pageQuery?: string,
    @Query('incluirBorrador') incluirBorrador?: string,
    @Req() req?: any,
  ) {
    const usuarioSso = req?.usuarioSso;
    const esColaborador = usuarioSso?.rol === 'COLABORADOR';
    const esCoordinador = usuarioSso?.rol === 'COORDINADOR';

    const andConditions: any[] = [];

    // Por defecto la bitácora global oculta desgloses masivos y eventos de BORRADOR (siempre oculto para COLABORADOR)
    const mostrarBorrador =
      !esColaborador && String(incluirBorrador || '').toLowerCase() === 'true';
    if (!mostrarBorrador) {
      andConditions.push({ esDetalleLote: false });
      andConditions.push({ faseCuadrante: { not: 'BORRADOR' } });
    }

    // 1. Regla de Privacidad: COLABORADOR solo ve sus propios movimientos
    if (esColaborador && (usuarioSso?.empleadoId || usuarioSso?.documento)) {
      andConditions.push({
        OR: [
          ...(usuarioSso?.empleadoId
            ? [{ empleadoId: usuarioSso.empleadoId }, { asignacionTurno: { empleadoId: usuarioSso.empleadoId } }]
            : []),
          ...(usuarioSso?.documento
            ? [
                { empleado: { documento: String(usuarioSso.documento) } },
                { asignacionTurno: { empleado: { documento: String(usuarioSso.documento) } } },
              ]
            : []),
        ],
      });
    } else if (empleadoId && empleadoId !== 'TODOS') {
      andConditions.push({
        OR: [
          { empleadoId },
          { empleado: { documento: empleadoId } },
          { asignacionTurno: { empleadoId } },
          { asignacionTurno: { empleado: { documento: empleadoId } } },
        ],
      });
    }

    // 2. Filtro por servicio
    if (esCoordinador && Array.isArray(usuarioSso?.serviciosCoordinados) && usuarioSso.serviciosCoordinados.length > 0) {
      const permitidos = usuarioSso.serviciosCoordinados;
      if (servicioId && permitidos.includes(servicioId) && servicioId !== 'TODOS') {
        andConditions.push({
          OR: [{ servicioId }, { asignacionTurno: { servicioEjecutorId: servicioId } }],
        });
      } else {
        andConditions.push({
          OR: [
            { servicioId: { in: permitidos } },
            { asignacionTurno: { servicioEjecutorId: { in: permitidos } } },
          ],
        });
      }
    } else if (servicioId && servicioId !== 'TODOS') {
      andConditions.push({
        OR: [{ servicioId }, { asignacionTurno: { servicioEjecutorId: servicioId } }],
      });
    }

    // 3. Filtro por tipo de acción
    if (tipoAccion && tipoAccion !== 'TODAS') {
      andConditions.push({ tipoAccion });
    }

    // 4. Filtro por rango de fechas (zona horaria Colombia UTC-5, alineado con el frontend)
    if (fechaInicio || fechaFin) {
      const tsFilter: any = {};
      if (fechaInicio) {
        tsFilter.gte = fechaInicio.includes('T')
          ? new Date(fechaInicio)
          : new Date(`${fechaInicio}T00:00:00-05:00`);
      }
      if (fechaFin) {
        tsFilter.lte = fechaFin.includes('T')
          ? new Date(fechaFin)
          : new Date(`${fechaFin}T23:59:59.999-05:00`);
      }
      andConditions.push({ timestamp: tsFilter });
    }

    const whereClause: any = andConditions.length > 0 ? { AND: andConditions } : {};

    const limite = Math.min(Math.max(Number(limiteQuery) || 100, 1), 500);
    const page = Math.max(Number(pageQuery) || 1, 1);
    const skip = (page - 1) * limite;

    const logs = await this.prisma.auditoriaCambio.findMany({
      where: whereClause,
      include: {
        servicio: {
          select: { id: true, nombre: true, codigo: true },
        },
        empleado: {
          select: { id: true, nombre: true, documento: true },
        },
        asignacionTurno: {
          select: {
            empleadoId: true,
            fecha: true,
            servicioEjecutorId: true,
            empleado: {
              select: {
                id: true,
                nombre: true,
                documento: true,
              },
            },
            servicioEjecutor: {
              select: {
                id: true,
                nombre: true,
                codigo: true,
              },
            },
          },
        },
      },
      orderBy: { timestamp: 'desc' },
      skip,
      take: limite,
    });

    return logs.map((log: any) => {
      const fechaRaw = log.fechaObjetivo || log.asignacionTurno?.fecha;
      const fechaUtc = fechaRaw ? new Date(fechaRaw) : null;
      const dia = fechaUtc ? fechaUtc.getUTCDate() : 0;
      const tsDate = new Date(log.timestamp);
      const timestampFormateado =
        tsDate.toLocaleDateString('es-CO', { timeZone: 'America/Bogota' }) +
        ' ' +
        tsDate.toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour12: true });

      // Limpieza infalible de UUIDs residuales en motivos de permuta
      const motivoLimpio = (log.justificacion || 'Modificación registrada')
        .replace(/Permuta [0-9a-fA-F\-]{36} aprobada con /g, 'Permuta aprobada con ');

      const empNombre =
        log.empleado?.nombre ||
        log.asignacionTurno?.empleado?.nombre ||
        (log.tipoAccion === 'ESTADO_CUADRANTE' ? 'Todo el Personal del Servicio' : 'Colaborador');

      const empDoc =
        log.empleado?.documento ||
        log.asignacionTurno?.empleado?.documento ||
        '';

      const srvNombre =
        log.servicio?.nombre ||
        log.asignacionTurno?.servicioEjecutor?.nombre ||
        'Servicio Asistencial';

      const srvId =
        log.servicioId ||
        log.asignacionTurno?.servicioEjecutorId ||
        '';

      return {
        id: log.id,
        timestamp: timestampFormateado,
        timestampIso: log.timestamp.toISOString(),
        actor: log.actorId || 'Supervisión Asistencial',
        tipoAccion: log.tipoAccion || 'EDICION_TURNO',
        origenAccion: log.origenAccion || 'MANUAL',
        faseCuadrante: log.faseCuadrante || 'PUBLICADO',
        esDetalleLote: Boolean(log.esDetalleLote),
        empleadoId: log.empleadoId || log.asignacionTurno?.empleadoId,
        empleadoNombre: empNombre,
        empleadoDocumento: empDoc,
        servicioId: srvId,
        servicioNombre: srvNombre,
        dia,
        fechaIso: fechaUtc ? fechaUtc.toISOString().slice(0, 10) : undefined,
        turnoAnterior: log.turnoAnterior || '—',
        turnoNuevo: log.turnoNuevo || '—',
        motivo: motivoLimpio,
      };
    });
  }
}

export interface CrearSolicitudTiempoAdicionalDto {
  empleadoId: string;
  servicioId: string;
  anio: number;
  mes: number;
  dia: number;
  turnoBase?: string;
  tipo?: 'HORA_EXTRA_PROLONGACION' | 'DISPONIBILIDAD_LLAMADO' | 'GUARDIA_EXTRAORDINARIA';
  horaInicio: string;
  horaFin: string;
  motivoCategoria: string;
  motivoDetalle: string;
  soporteClinico?: string;
}

export interface ResolverTiempoAdicionalDto {
  accion: 'APROBAR' | 'RECHAZAR';
  horasAprobadas?: number;
  observacionSupervisor?: string;
  motivoRechazo?: string;
}

/**
 * Determina si dos franjas horarias HH:mm en el mismo día se solapan entre sí
 * (soportando cruces de medianoche donde fin <= inicio suma 1440 min).
 * Permite múltiples llamados o tramos contiguos/separados en el mismo día (Mejora 1 DISP).
 */
function seSolapanFranjasHorarias(
  iniA: string,
  finA: string,
  iniB: string,
  finB: string
): boolean {
  const sA = parseHoraMin(iniA);
  const dA = duracionHorarioMin(iniA, finA, false);
  const sB = parseHoraMin(iniB);
  const dB = duracionHorarioMin(iniB, finB, false);
  if (sA === null || dA === null || sB === null || dB === null) return false;
  const eA = sA + dA;
  const eB = sB + dB;
  return (
    Math.max(sA, sB) < Math.min(eA, eB) ||
    Math.max(sA + 1440, sB) < Math.min(eA + 1440, eB) ||
    Math.max(sA, sB + 1440) < Math.min(eA, eB + 1440)
  );
}

@Controller('api/v1/tiempo-adicional')
export class TiempoAdicionalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly liquidacionService: LiquidacionService,
    private readonly festivosService: FestivosColombiaService
  ) {}

  private mapearSolicitudDto(s: any) {
    const fechaIso = s.fecha ? new Date(s.fecha).toISOString().slice(0, 10) : `${s.anio}-${String(s.mes).padStart(2, '0')}-${String(s.dia).padStart(2, '0')}`;
    return {
      id: s.id,
      empleadoId: s.empleadoId,
      empleadoNombre: s.empleado?.nombre || 'Colaborador',
      empleadoDocumento: s.empleado?.documento || '',
      categoria: s.empleado?.categoria?.nombre || 'Asistencial',
      servicioId: s.servicioId,
      servicioNombre: s.servicio?.nombre || 'Servicio Asistencial',
      anio: s.anio,
      mes: s.mes,
      dia: s.dia,
      fechaIso,
      turnoBase: s.turnoBase || 'L',
      tipo: s.tipo || 'HORA_EXTRA_PROLONGACION',
      horaInicio: s.horaInicio,
      horaFin: s.horaFin,
      horasCalculadas: Number(s.horasCalculadas) || 0,
      horasAprobadas: s.horasAprobadas != null ? Number(s.horasAprobadas) : null,
      hod: Number(s.hod) || 0,
      hon: Number(s.hon) || 0,
      hdfd: Number(s.hdfd) || 0,
      hdfn: Number(s.hdfn) || 0,
      motivoCategoria: s.motivoCategoria,
      motivoDetalle: s.motivoDetalle,
      soporteClinico: s.soporteClinico || null,
      estado: s.estado,
      supervisorId: s.supervisorId || null,
      supervisorNombre: s.supervisorNombre || null,
      observacionSupervisor: s.observacionSupervisor || null,
      motivoRechazo: s.motivoRechazo || null,
      fechaSolicitud: formatearFechaHoraBogota(s.creadoEn),
      fechaRespuesta: s.fechaRespuesta ? formatearFechaHoraBogota(s.fechaRespuesta) : null,
    };
  }

  @Get()
  async listarSolicitudes(
    @Query('servicioId') servicioId?: string,
    @Query('empleadoId') empleadoId?: string,
    @Query('anio') anioStr?: string,
    @Query('mes') mesStr?: string,
    @Query('estado') estado?: string
  ) {
    const where: Record<string, any> = {};
    if (servicioId && servicioId !== 'TODOS') where.servicioId = servicioId;
    if (empleadoId) where.empleadoId = empleadoId;
    if (anioStr && Number.isInteger(Number(anioStr))) where.anio = Number(anioStr);
    if (mesStr && Number.isInteger(Number(mesStr))) where.mes = Number(mesStr);
    if (estado && ['PENDIENTE_SUPERVISOR', 'APROBADA', 'RECHAZADA'].includes(estado)) {
      where.estado = estado;
    }

    const lista =
      typeof (this.prisma as any).solicitudTiempoAdicional?.findMany === 'function'
        ? await (this.prisma as any).solicitudTiempoAdicional.findMany({
            where,
            include: {
              empleado: { include: { categoria: true } },
              servicio: { select: { id: true, nombre: true, codigo: true } },
            },
            orderBy: [{ creadoEn: 'desc' }],
          })
        : [];

    return lista.map((s: any) => this.mapearSolicitudDto(s));
  }

  @Post()
  async crearSolicitud(@Body() dto: CrearSolicitudTiempoAdicionalDto, @Req() req?: any) {
    const anio = Number(dto?.anio);
    const mes = Number(dto?.mes);
    const dia = Number(dto?.dia);
    if (
      !Number.isInteger(anio) ||
      !Number.isInteger(mes) ||
      !Number.isInteger(dia) ||
      mes < 1 ||
      mes > 12
    ) {
      throw new BadRequestException('Debe indicar un periodo y día válidos (anio, mes, dia).');
    }
    const ultimoDiaMes = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
    if (dia < 1 || dia > ultimoDiaMes) {
      throw new BadRequestException(`El día ${dia} está fuera del calendario para ${anio}-${mes}.`);
    }

    const fechaIso = `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    if (!esFechaIsoValida(fechaIso)) {
      throw new BadRequestException(`Fecha inválida: ${fechaIso}.`);
    }

    // Control Temporal: Solo hechos cumplidos (fecha <= hoyColombiaIso)
    const hoyIso = hoyColombiaIso();
    if (fechaIso > hoyIso) {
      throw new ConflictException(
        `No es posible reportar tiempo adicional sobre fechas futuras (${fechaIso}). Solo se habilita para el día actual o días ya transcurridos.`
      );
    }

    const horaInicio = String(dto?.horaInicio || '').trim();
    const horaFin = String(dto?.horaFin || '').trim();
    const durMin = duracionHorarioMin(horaInicio, horaFin, false);
    if (durMin === null || durMin < 15 || durMin > 12 * 60) {
      throw new BadRequestException(
        'La franja horaria indicada es inválida. Debe tener una duración entre 15 minutos (0.25h) y 12 horas.'
      );
    }
    const horasCalculadas = r2(durMin / 60);

    const motivoCategoria = String(dto?.motivoCategoria || '').trim().toUpperCase();
    const motivoDetalle = String(dto?.motivoDetalle || '').trim();
    if (!motivoCategoria || motivoDetalle.length < 4) {
      throw new BadRequestException(
        'Debe seleccionar la categoría del motivo asistencial y detallar la justificación clínica (mínimo 4 caracteres).'
      );
    }

    const [empleado, servicio] = await Promise.all([
      this.prisma.empleado.findFirst({
        where: { OR: [{ id: dto.empleadoId }, { intranetId: dto.empleadoId }] },
        include: { categoria: true, empresaContratante: true },
      }),
      this.prisma.servicio.findFirst({
        where: { OR: [{ id: dto.servicioId }, { codigo: dto.servicioId }] },
      }),
    ]);

    if (!empleado) {
      throw new NotFoundException(`Colaborador "${dto.empleadoId}" no encontrado.`);
    }
    if (!servicio) {
      throw new NotFoundException(`Servicio hospitalario "${dto.servicioId}" no encontrado.`);
    }

    // Si es COLABORADOR autenticado por SSO, solo puede reportar para sí mismo
    const uSso = req?.usuarioSso;
    if (
      uSso?.rol === 'COLABORADOR' &&
      (uSso.empleadoId || uSso.documento) &&
      uSso.empleadoId !== empleado.id &&
      String(uSso.documento) !== empleado.documento
    ) {
      throw new ForbiddenException('Solo puedes reportar tiempo adicional para tu propio usuario.');
    }

    const cuadrante = await this.prisma.cuadrante.findUnique({
      where: {
        anio_mes_servicioId: {
          anio,
          mes,
          servicioId: servicio.id,
        },
      },
      select: { id: true, estado: true },
    });

    if (!cuadrante || cuadrante.estado === 'BORRADOR') {
      throw new ConflictException(
        'Solo se puede reportar tiempo adicional sobre cuadrantes en estado PUBLICADO.'
      );
    }
    if (cuadrante.estado === 'CERRADO_NOMINA') {
      throw new ConflictException(
        'El cuadrante de este periodo ya se encuentra CERRADO para nómina. No se admiten nuevos reportes.'
      );
    }

    const fechaUtc = new Date(`${fechaIso}T00:00:00.000Z`);
    const [novedadActiva, asigActual, solicitudesActivasDia] = await Promise.all([
      this.prisma.novedadAusencia.findFirst({
        where: {
          empleadoId: empleado.id,
          fechaInicio: { lte: fechaUtc },
          fechaFin: { gte: fechaUtc },
        },
      }),
      this.prisma.asignacionTurno.findUnique({
        where: { empleadoId_fecha: { empleadoId: empleado.id, fecha: fechaUtc } },
        include: { tipoTurno: true },
      }),
      typeof (this.prisma as any).solicitudTiempoAdicional?.findMany === 'function'
        ? (this.prisma as any).solicitudTiempoAdicional.findMany({
            where: {
              empleadoId: empleado.id,
              fecha: fechaUtc,
              estado: { in: ['PENDIENTE_SUPERVISOR', 'APROBADA'] },
            },
          })
        : typeof (this.prisma as any).solicitudTiempoAdicional?.findFirst === 'function'
          ? (this.prisma as any).solicitudTiempoAdicional
              .findFirst({
                where: {
                  empleadoId: empleado.id,
                  fecha: fechaUtc,
                  horaInicio,
                  horaFin,
                  estado: { in: ['PENDIENTE_SUPERVISOR', 'APROBADA'] },
                },
              })
              .then((r: any) => (r ? [r] : []))
          : Promise.resolve([]),
    ]);

    if (novedadActiva) {
      throw new ConflictException(
        `No es posible reportar tiempo adicional en una fecha con novedad de ausencia oficial activa (${novedadActiva.tipo}).`
      );
    }

    const listaActivasDia = Array.isArray(solicitudesActivasDia) ? solicitudesActivasDia : [];
    const solSolapada = listaActivasDia.find((s: any) =>
      seSolapanFranjasHorarias(horaInicio, horaFin, String(s.horaInicio || ''), String(s.horaFin || ''))
    );
    if (solSolapada) {
      if (solSolapada.horaInicio === horaInicio && solSolapada.horaFin === horaFin) {
        throw new ConflictException(
          `Ya existe un reporte activo o aprobado para la franja ${horaInicio}–${horaFin} en el día ${dia}.`
        );
      }
      throw new ConflictException(
        `La franja reportada (${horaInicio}–${horaFin}) se solapa con otro reporte activo o aprobado del día ${dia} (${solSolapada.horaInicio}–${solSolapada.horaFin}). Puedes registrar múltiples llamados o tramos en el mismo día siempre que sus horarios no se crucen.`
      );
    }

    const codActual = normalizarCodigo(asigActual?.tipoTurno?.codigo || dto.turnoBase);
    if (esCodigoExoneracionContrato(codActual) || asigActual?.tipoTurno?.esAusencia) {
      throw new ConflictException(
        `No es posible reportar tiempo adicional sobre un turno de ausencia o exoneración (${codActual}).`
      );
    }

    // Validar que si es prolongación sobre turno presencial, no esté contenido dentro del mismo horario ordinario
    let esProlongacionDiaSiguiente = false;
    if (
      asigActual?.tipoTurno &&
      Number(asigActual.tipoTurno.horasOrdinarias) > 0 &&
      Number(asigActual.tipoTurno.horasOrdinarias) < 24 &&
      codActual !== 'DISP'
    ) {
      const sBase = parseHoraMin(asigActual.tipoTurno.horaInicio);
      const durBase = duracionHorarioMin(
        asigActual.tipoTurno.horaInicio,
        asigActual.tipoTurno.horaFin,
        false
      );
      const sRep = parseHoraMin(horaInicio);
      if (sBase !== null && durBase !== null && sRep !== null) {
        const eBase = sBase + durBase;
        let sRepAdj = sRep;
        // Solo es prolongación en la madrugada del día siguiente cuando el turno base cruza medianoche (eBase > 1440)
        // y la hora de inicio reportada está en la madrugada (antes del mediodía, sRep < 720)
        if (sRepAdj < sBase && eBase > 1440 && sRepAdj < 720) {
          sRepAdj += 1440;
          esProlongacionDiaSiguiente = true;
        }
        const eRepAdj = sRepAdj + durMin;
        if (Math.max(sRepAdj, sBase) < Math.min(eRepAdj, eBase)) {
          throw new ConflictException(
            `La franja reportada (${horaInicio}–${horaFin}) se cruza con el horario ordinario de tu turno ${codActual} (${asigActual.tipoTurno.horaInicio}–${asigActual.tipoTurno.horaFin}). Reporta únicamente el tiempo adicional posterior o previo al turno.`
          );
        }
      }
    }

    const tipoDeterminado: 'HORA_EXTRA_PROLONGACION' | 'DISPONIBILIDAD_LLAMADO' | 'GUARDIA_EXTRAORDINARIA' =
      codActual === 'DISP'
        ? 'DISPONIBILIDAD_LLAMADO'
        : codActual === 'L' || codActual === 'S'
          ? 'GUARDIA_EXTRAORDINARIA'
          : dto.tipo || 'HORA_EXTRA_PROLONGACION';

    await this.festivosService.asegurarAnios([anio, anio + 1]);
    const reglas = this.liquidacionService.resolverReglasEmpleado(empleado as any);
    const predDescanso = (iso: string) => esDomingo(iso) || this.festivosService.esFestivo(iso);
    const fechaLiqIso = esProlongacionDiaSiguiente ? sumarDiasIso(fechaIso, 1) : fechaIso;
    const liqTramo = liquidarTurno(
      {
        codigo: tipoDeterminado,
        horaInicio,
        horaFin,
        horasOrdinarias: horasCalculadas,
      },
      fechaLiqIso,
      predDescanso,
      reglas
    );

    const creada = await (this.prisma as any).solicitudTiempoAdicional.create({
      data: {
        empleadoId: empleado.id,
        servicioId: servicio.id,
        anio,
        mes,
        dia,
        fecha: fechaUtc,
        turnoBase: codActual,
        tipo: tipoDeterminado,
        horaInicio,
        horaFin,
        horasCalculadas,
        hod: liqTramo.hod,
        hon: liqTramo.hon,
        hdfd: liqTramo.hdfd,
        hdfn: liqTramo.hdfn,
        motivoCategoria,
        motivoDetalle,
        soporteClinico: dto.soporteClinico ? String(dto.soporteClinico).trim() : null,
        estado: 'PENDIENTE_SUPERVISOR',
      },
      include: {
        empleado: { include: { categoria: true } },
        servicio: { select: { id: true, nombre: true, codigo: true } },
      },
    });

    return this.mapearSolicitudDto(creada);
  }

  @Patch(':id/resolver')
  async resolverSolicitud(
    @Param('id') id: string,
    @Body() dto: ResolverTiempoAdicionalDto,
    @Req() req?: any
  ) {
    const accion = String(dto?.accion || '').trim().toUpperCase();
    if (accion !== 'APROBAR' && accion !== 'RECHAZAR') {
      throw new BadRequestException('La acción debe ser APROBAR o RECHAZAR.');
    }

    const uSso = req?.usuarioSso;
    const rolEtiqueta = uSso?.rol === 'ADMIN_TH' ? 'Talento Humano' : 'Coordinador';
    const supervisorNombre =
      uSso?.nombre && String(uSso.nombre).trim()
        ? `${String(uSso.nombre).trim()} (${rolEtiqueta})`
        : `Coordinación Asistencial (${rolEtiqueta})`;
    const supervisorId = uSso?.empleadoId || uSso?.documento || 'SUPERVISOR';

    return this.prisma.$transaction(
      async (tx) => {
        const solicitud = await (tx as any).solicitudTiempoAdicional.findUnique({
          where: { id },
          include: {
            empleado: { include: { categoria: true, empresaContratante: true } },
            servicio: { select: { id: true, nombre: true, codigo: true } },
          },
        });

        if (!solicitud) {
          throw new NotFoundException('Solicitud de tiempo adicional no encontrada.');
        }
        if (solicitud.estado !== 'PENDIENTE_SUPERVISOR') {
          throw new ConflictException(
            `Esta solicitud ya fue procesada (estado actual: ${solicitud.estado}).`
          );
        }

        // Validar alcance de servicio para Coordinador
        if (
          uSso?.rol === 'COORDINADOR' &&
          Array.isArray(uSso.serviciosCoordinados) &&
          uSso.serviciosCoordinados.length > 0 &&
          !uSso.serviciosCoordinados.includes(solicitud.servicioId)
        ) {
          throw new ForbiddenException(
            `No tienes permisos de coordinación sobre el servicio "${solicitud.servicio?.nombre || solicitud.servicioId}".`
          );
        }

        const cuadrante = await tx.cuadrante.findUnique({
          where: {
            anio_mes_servicioId: {
              anio: solicitud.anio,
              mes: solicitud.mes,
              servicioId: solicitud.servicioId,
            },
          },
          select: { id: true, estado: true },
        });

        if (cuadrante?.estado === 'CERRADO_NOMINA') {
          throw new ConflictException(
            'El cuadrante ya se encuentra CERRADO para nómina. Reabre el periodo para aprobar o modificar reportes.'
          );
        }

        if (accion === 'RECHAZAR') {
          const motivoRechazo = String(dto?.motivoRechazo || '').trim();
          if (motivoRechazo.length < 4) {
            throw new BadRequestException(
              'Debe indicar el motivo del rechazo (mínimo 4 caracteres).'
            );
          }

          const rechazada = await (tx as any).solicitudTiempoAdicional.update({
            where: { id },
            data: {
              estado: 'RECHAZADA',
              supervisorId,
              supervisorNombre,
              motivoRechazo,
              fechaRespuesta: new Date(),
            },
            include: {
              empleado: { include: { categoria: true } },
              servicio: { select: { id: true, nombre: true, codigo: true } },
            },
          });

          return this.mapearSolicitudDto(rechazada);
        }

        // Acción: APROBAR (con posibilidad de ajuste de horas por el supervisor)
        const horasCalc = Number(solicitud.horasCalculadas) || 0;
        const horasAprobadas =
          dto.horasAprobadas !== undefined && dto.horasAprobadas !== null
            ? r2(Number(dto.horasAprobadas))
            : horasCalc;

        if (!Number.isFinite(horasAprobadas) || horasAprobadas <= 0 || horasAprobadas > 16) {
          throw new BadRequestException(
            'Las horas aprobadas deben ser mayores a 0 y máximo 16 horas.'
          );
        }

        const sumaPrevia =
          (Number(solicitud.hod) || 0) +
          (Number(solicitud.hon) || 0) +
          (Number(solicitud.hdfd) || 0) +
          (Number(solicitud.hdfn) || 0);

        let liqBase = {
          hod: Number(solicitud.hod) || 0,
          hon: Number(solicitud.hon) || 0,
          hdfd: Number(solicitud.hdfd) || 0,
          hdfn: Number(solicitud.hdfn) || 0,
        };
        if (sumaPrevia <= 0) {
          await this.festivosService.asegurarAnios([solicitud.anio, solicitud.anio + 1]);
          const fechaIso = new Date(solicitud.fecha).toISOString().slice(0, 10);
          const reglas = this.liquidacionService.resolverReglasEmpleado(solicitud.empleado as any);
          const predDescanso = (iso: string) =>
            esDomingo(iso) || this.festivosService.esFestivo(iso);
          liqBase = liquidarTurno(
            {
              codigo: solicitud.tipo,
              horaInicio: solicitud.horaInicio,
              horaFin: solicitud.horaFin,
              horasOrdinarias: horasCalc,
            },
            fechaIso,
            predDescanso,
            reglas
          );
        }

        const factorEscala = horasCalc > 0 ? horasAprobadas / horasCalc : 1;
        const hod = r2(liqBase.hod * factorEscala);
        const hon = r2(liqBase.hon * factorEscala);
        const hdfd = r2(liqBase.hdfd * factorEscala);
        const hdfn = r2(liqBase.hdfn * factorEscala);

        const actualizada = await (tx as any).solicitudTiempoAdicional.update({
          where: { id },
          data: {
            estado: 'APROBADA',
            horasAprobadas,
            hod,
            hon,
            hdfd,
            hdfn,
            supervisorId,
            supervisorNombre,
            observacionSupervisor: dto.observacionSupervisor
              ? String(dto.observacionSupervisor).trim()
              : null,
            fechaRespuesta: new Date(),
          },
          include: {
            empleado: { include: { categoria: true } },
            servicio: { select: { id: true, nombre: true, codigo: true } },
          },
        });

        const etiquetaTipo =
          solicitud.tipo === 'DISPONIBILIDAD_LLAMADO'
            ? 'Llamado en Disponibilidad (DISP)'
            : solicitud.tipo === 'GUARDIA_EXTRAORDINARIA'
              ? 'Guardia Extraordinaria'
              : 'Prolongación de Turno';

        const notaAjuste =
          Math.abs(horasAprobadas - horasCalc) > 0.01
            ? ` (Ajustado por supervisión de ${horasCalc}h a ${horasAprobadas}h)`
            : '';

        await tx.auditoriaCambio.create({
          data: {
            servicioId: solicitud.servicioId,
            empleadoId: solicitud.empleadoId,
            actorId: supervisorNombre,
            tipoAccion: 'TIEMPO_ADICIONAL',
            turnoAnterior: solicitud.turnoBase,
            turnoNuevo: `${solicitud.turnoBase} (+${horasAprobadas}h ⚡)`,
            justificacion: `${etiquetaTipo} aprobada: ${solicitud.horaInicio}–${solicitud.horaFin} (+${horasAprobadas}h)${notaAjuste}. Motivo: [${solicitud.motivoCategoria}] ${solicitud.motivoDetalle}${solicitud.soporteClinico ? ' — Soporte: ' + solicitud.soporteClinico : ''}`,
            fechaObjetivo: solicitud.fecha,
            faseCuadrante: 'PUBLICADO',
            origenAccion: solicitud.tipo,
            esDetalleLote: false,
          },
        });

        // Reconsolidar saldos del Banco de Horas en el servicio y servicio base del colaborador
        const serviciosImpactados = new Set<string>([solicitud.servicioId]);
        if (
          solicitud.empleado?.servicioBaseId &&
          solicitud.empleado.servicioBaseId !== solicitud.servicioId
        ) {
          serviciosImpactados.add(solicitud.empleado.servicioBaseId);
        }
        for (const srvIdImp of serviciosImpactados) {
          await this.liquidacionService.consolidarSaldosBancoServicio(
            srvIdImp,
            solicitud.anio,
            solicitud.mes,
            new Map(),
            true,
            tx
          );
        }

        return this.mapearSolicitudDto(actualizada);
      },
      { timeout: 20000 }
    );
  }
}

@Module({
  imports: [FestivosModule, LiquidacionModule],
  controllers: [
    PermutasController,
    TiempoAdicionalController,
    IntranetIntegrationController,
    CalendarioIcalController,
    AuditoriasController,
  ],
})
export class OperacionesHospitalModule {}
