import { Component, ElementRef, EventEmitter, HostListener, Input, OnDestroy, Output, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  contarDiasHabilesMes,
  esCodigoAusenciaIntranet,
  esCodigoExoneracionContrato,
  formatearPorcentaje,
  hoyColombiaIso,
  obtenerHorasAmortizacionTurno,
  r2,
  resumenNormativoPeriodo,
  SEMAFORO_BANCO_HORAS,
} from '../../shared/liquidacion-horas';
import { FestivosColombiaHelper } from '../../festivos-colombia.helper';
import {
  clasificarFamiliaTurnoPaleta,
  construirAtajosNumericosPaleta,
  MapaAtajosPaleta,
  obtenerTandasBreakDeTurno,
} from '../../calculo-turnos.helper';
import { FormsModule } from '@angular/forms';
import {
  CeldaAsignacion,
  CoberturaTurnoDia,
  DiaColumna,
  EmpleadoHospital,
  EmpresaContratante,
  InfraccionNormativa,
  MacroprocesoInfo,
  NOMBRES_MESES,
  ServicioHospitalario,
  TipoTurnoConfig,
} from '../../models';
import {
  FilaCoberturaTurno,
  ResumenCoberturaTurnosServicio,
  ResumenSimultaneidadBreaksServicio,
} from '../../stores/cuadrante.store';

@Component({
  selector: 'app-planificador-cuadrante',
  standalone: true,
  imports: [CommonModule, FormsModule],
  styleUrl: './planificador-cuadrante.component.css',
  template: `
    <section class="toolbar-controls toolbar-eje3">
      <!-- CARRIL IZQUIERDO: SERVICIO ACTIVO -->
      <div class="toolbar-zone toolbar-zone-context">
        <div
          class="control-item control-item-servicio"
          [title]="servicioActual ? ('Servicio hospitalario activo: ' + servicioActual.nombre + ' (' + servicioActual.codigo + ')') : 'Servicio hospitalario activo (agrupado por Macroproceso del Mapa de Procesos)'">
          <select
            class="select-context select-servicio"
            aria-label="Seleccionar servicio hospitalario"
            [title]="servicioActual ? (servicioActual.nombre + ' (' + servicioActual.codigo + ')') : 'Seleccionar servicio hospitalario'"
            [ngModel]="servicioSeleccionadoId"
            (ngModelChange)="cambiarServicio.emit($event)">
            @for (grupo of serviciosAgrupadosPorMacroproceso; track grupo.macro.codigo) {
              <optgroup [label]="grupo.macro.icono + ' ' + grupo.macro.nombreCorto">
                @for (srv of grupo.servicios; track srv.id) {
                  <option [value]="srv.id">{{ srv.nombre }} ({{ srv.codigo }})</option>
                }
              </optgroup>
            }
          </select>
        </div>
      </div>

      <!-- CARRIL CENTRAL: DÍAS HÁBILES | PERIODO / FECHA | HORAS LABORALES -->
      <div class="stepper-cluster toolbar-zone-period">
        <div class="period-stepper-row">
          <span
            class="period-meta-pill period-meta-dh font-mono"
            [attr.aria-label]="diasHabilesMesResumen + ' días hábiles en el mes'"
            [title]="tooltipDiasHabilesMes">
            <span class="pm-unit">Días hábil</span>
            <span class="pm-val">{{ diasHabilesMesResumen }}</span>
          </span>

          <div class="month-stepper month-stepper-toolbar" title="Navegar entre meses y años">
            <button
              type="button"
              class="btn-nav-month"
              aria-label="Ir al mes anterior"
              (click)="navegarMes.emit(-1)"
              title="Ir al mes anterior">
              ◀
            </button>
            <span
              class="period-compact-display"
              [class.is-published]="estadoCuadrante === 'PUBLICADO'"
              [class.is-locked]="estadoCuadrante === 'CERRADO_NOMINA'"
              [attr.aria-label]="'Periodo de planificación: ' + periodoAbreviado"
              [title]="tituloPeriodoStepper">
              {{ periodoAbreviado }}
            </span>
            <button
              type="button"
              class="btn-nav-month"
              aria-label="Ir al mes siguiente"
              (click)="navegarMes.emit(1)"
              title="Ir al mes siguiente">
              ▶
            </button>
            @if (!esPeriodoActual) {
              <button
                type="button"
                class="btn-hoy-period"
                (click)="irAMesActual.emit()"
                title="Volver al mes y año actual">
                Hoy
              </button>
            }
          </div>

          <span
            class="period-meta-pill period-meta-horas font-mono"
            [attr.aria-label]="horasLaboralesPredominanteResumen.horas + ' horas laborales del mes'"
            [title]="tooltipHorasLaboralesMes">
            <span class="pm-unit">Horas labor</span>
            <span class="pm-val">{{ horasLaboralesPredominanteResumen.horas }}h</span>
          </span>
        </div>
        @if (estadoCuadrante === 'PUBLICADO') {
          <span class="stepper-pill-status pill-published">Publicado</span>
        } @else if (estadoCuadrante === 'CERRADO_NOMINA') {
          <span class="stepper-pill-status pill-locked">Cerrado</span>
        }
      </div>

      <!-- CARRIL DERECHO: HERRAMIENTAS DE EDICIÓN Y GOBERNANZA -->
      <div class="toolbar-zone-right">
        <div class="toolbar-zone toolbar-zone-tools">
          <!-- Asistente y Acciones de Cuadrante -->
          <button
            type="button"
            class="btn-tool btn-tool-wizard"
            (click)="ejecutarAutocompletarHuecos.emit()"
            title="Autocompletar turnos faltantes respetando descansos y normativa colombiana">
            ✨ Auto
          </button>

          <button
            type="button"
            class="btn-tool btn-tool-limpiar"
            (click)="limpiarCuadranteCompleto.emit()"
            title="Borra todos los turnos para armar a mano (conserva VAC/INC)">
            🧹 Limpiar
          </button>
        </div>

        <div class="toolbar-zone toolbar-zone-governance">
        <button
          type="button"
          class="intranet-status-pill"
          aria-label="Estado de sincronización con Intranet (clic para actualizar)"
          (click)="sincronizarNovedadesIntranet.emit()"
          [disabled]="sincronizandoNovedades"
          [title]="'Intranet: sincronización automática activa (' + (ultimaSincronizacionIntranet || 'al día') + ') · Clic para forzar actualización'">
          <span class="live-dot"></span>
          <span class="intranet-sync-glyph" [class.is-spinning]="sincronizandoNovedades" aria-hidden="true">↻</span>
        </button>

        <button
          type="button"
          class="btn-tool btn-tool-excel"
          aria-label="Exportar pre-nómina y desglose de horas a Excel (.csv)"
          (click)="exportarExcelNomina.emit()"
          title="Exportar pre-nómina y desglose de horas a Excel / CSV (.csv)">
          <svg
            class="excel-icon-svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true">
            <rect x="8" y="3" width="14" height="18" rx="2" fill="#185c37"/>
            <path d="M15 3h5a2 2 0 0 1 2 2v3.5h-7V3Z" fill="#33c481"/>
            <path d="M8 5a2 2 0 0 1 2-2h5v5.5H8V5Z" fill="#21a366"/>
            <rect x="15" y="8.5" width="7" height="4" fill="#21a366"/>
            <rect x="15" y="12.5" width="7" height="4" fill="#107c41"/>
            <path d="M15 16.5h7V19a2 2 0 0 1-2 2h-5v-4.5Z" fill="#185c37"/>
            <path d="M8 8.5h14M8 12.5h14M8 16.5h14M15 3v18" stroke="#ffffff" stroke-opacity="0.35" stroke-width="0.7"/>
            <rect x="2" y="6" width="12" height="12" rx="2" fill="#107c41" stroke="#0b5c2e" stroke-width="0.6"/>
            <path d="M5.3 9.1L10.7 14.9M10.7 9.1L5.3 14.9" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round"/>
          </svg>
        </button>

        @if (!esCoordinador && estadoCuadrante === 'PUBLICADO') {
          <button
            type="button"
            class="btn-tool btn-tool-revert"
            (click)="revertirABorrador.emit()"
            title="Devolver este cuadrante a estado Borrador (Exclusivo Talento Humano)">
            ↩️ Borrador
          </button>
        }

        <button
          type="button"
          class="btn-cta-primary"
          [attr.data-estado]="estadoCuadrante"
          (click)="cambiarEstadoCuadrante.emit()"
          [disabled]="esCoordinador && (estadoCuadrante === 'PUBLICADO' || estadoCuadrante === 'CERRADO_NOMINA')"
          [title]="esCoordinador && (estadoCuadrante === 'PUBLICADO' || estadoCuadrante === 'CERRADO_NOMINA') ? 'Solo Talento Humano / Nómina puede cerrar o reabrir meses publicados' : ''">
          @if (estadoCuadrante === 'SIN_PLANIFICAR') {
            📝 Iniciar Borrador
          } @else if (estadoCuadrante === 'BORRADOR') {
            🚀 Publicar Cuadro
          } @else if (estadoCuadrante === 'PUBLICADO') {
            🔒 Cerrar Nómina
          } @else {
            🔓 Reabrir Cuadro
          }
        </button>
        </div>
      </div>
    </section>

    <!-- PALETA DE TURNOS (COMPACTA 1 FILA ↔ DETALLADA CON DESCRIPCIÓN Y HORARIO EN FLUJO) -->
    <section class="thurni-palette-bar" [class.is-detailed]="paletaDetallada" aria-label="Paleta de turnos">
      @if (!paletaDetallada) {
        <div class="palette-compact-row">
          <div class="palette-clusters-scroll">
            <div class="palette-clusters-wrapper">
              <!-- BLOQUE 1: HERRAMIENTAS (PUNTERO Y BORRADOR) -->
              <div class="palette-cluster cluster-tools">
                <span class="cluster-tag" title="Herramientas de navegación y limpieza" aria-hidden="true">🛠️</span>
                <button
                  type="button"
                  class="shift-chip pointer-chip"
                  aria-label="Herramienta Puntero: Navegar e inspeccionar celdas"
                  [attr.aria-pressed]="turnoPincelActivo === 'POINTER'"
                  [class.selected]="turnoPincelActivo === 'POINTER'"
                  (click)="seleccionarPincel.emit('POINTER')"
                  title="Puntero: Navegar e inspeccionar celdas (Usa teclas 1–9, 0 = Libre o escribe el código del turno)">
                  <span class="chip-code">👆</span>
                </button>

                <button
                  type="button"
                  class="shift-chip eraser-chip"
                  aria-label="Herramienta Borrador: Limpiar turno asignado"
                  [attr.aria-pressed]="turnoPincelActivo === ''"
                  [class.selected]="turnoPincelActivo === ''"
                  draggable="true"
                  (dragstart)="onDragStartPaleta('', $event)"
                  (click)="seleccionarPincel.emit('')"
                  title="Borrador: Limpiar turno asignado (Tecla Supr / Delete)">
                  <span class="chip-code">🧽</span>
                </button>
              </div>

              <!-- BLOQUE 2: OPERATIVOS DIURNOS -->
              @if (turnosDiurnos.length > 0) {
                <div class="palette-cluster cluster-diurnos">
                  <span class="cluster-tag tag-diurno" title="Familia Diurna (Horas ordinarias solares)" aria-hidden="true">☀️</span>
                  @for (t of turnosDiurnos; track t.codigo) {
                    <button
                      type="button"
                      class="shift-chip"
                      [attr.aria-pressed]="turnoPincelActivo === t.codigo"
                      [attr.aria-label]="'Turno ' + t.codigo + ': ' + t.nombre"
                      [class.selected]="turnoPincelActivo === t.codigo"
                      [style.background-color]="t.bgHex"
                      [style.color]="t.textHex"
                      [style.border-color]="t.borderHex"
                      draggable="true"
                      (dragstart)="onDragStartPaleta(t.codigo, $event)"
                      (click)="seleccionarPincel.emit(t.codigo)"
                      [title]="construirTooltipPaleta(t)">
                      <span class="chip-code">{{ t.codigo }}</span>
                    </button>
                  }
                </div>
              }

              <!-- BLOQUE 3: GUARDIAS Y NOCHES -->
              @if (turnosGuardiasNoches.length > 0) {
                <div class="palette-cluster cluster-guardias">
                  <span class="cluster-tag tag-guardia" title="Familia Guardias & Noches (Recargo nocturno y dominical)" aria-hidden="true">🌙</span>
                  @for (t of turnosGuardiasNoches; track t.codigo) {
                    <button
                      type="button"
                      class="shift-chip chip-heavy"
                      [attr.aria-pressed]="turnoPincelActivo === t.codigo"
                      [attr.aria-label]="'Turno ' + t.codigo + ': ' + t.nombre"
                      [class.selected]="turnoPincelActivo === t.codigo"
                      [class.chip-24]="t.codigo === 'G24' || t.horasOrdinarias >= 24"
                      [style.background-color]="t.bgHex"
                      [style.color]="t.textHex"
                      [style.border-color]="t.borderHex"
                      draggable="true"
                      (dragstart)="onDragStartPaleta(t.codigo, $event)"
                      (click)="seleccionarPincel.emit(t.codigo)"
                      [title]="construirTooltipPaleta(t)">
                      <span class="chip-code">{{ t.codigo }}</span>
                    </button>
                  }
                </div>
              }

              <!-- BLOQUE 4: DESCANSOS Y BANCO -->
              @if (turnosDescansos.length > 0) {
                <div class="palette-cluster cluster-descansos">
                  <span class="cluster-tag tag-descanso" title="Familia Descanso Legal y Banco de Horas" aria-hidden="true">☕</span>
                  @for (t of turnosDescansos; track t.codigo) {
                    <button
                      type="button"
                      class="shift-chip"
                      [attr.aria-pressed]="turnoPincelActivo === t.codigo"
                      [attr.aria-label]="'Turno ' + t.codigo + ': ' + t.nombre"
                      [class.selected]="turnoPincelActivo === t.codigo"
                      [style.background-color]="t.bgHex"
                      [style.color]="t.textHex"
                      [style.border-color]="t.borderHex"
                      draggable="true"
                      (dragstart)="onDragStartPaleta(t.codigo, $event)"
                      (click)="seleccionarPincel.emit(t.codigo)"
                      [title]="construirTooltipPaleta(t)">
                      <span class="chip-code">{{ t.codigo }}</span>
                    </button>
                  }
                </div>
              }

              <!-- BLOQUE 5: AUSENCIAS OFICIALES INTRANET (SOLO LECTURA / LEYENDA VISUAL) -->
              @if (turnosAusencias.length > 0) {
                <div class="palette-cluster cluster-ausencias">
                  <span class="cluster-tag tag-ausencia" title="Novedades oficiales de Intranet (Solo lectura)" aria-hidden="true">🔒</span>
                  @for (t of turnosAusencias; track t.codigo) {
                    <span
                      class="shift-chip shift-chip-readonly"
                      [attr.aria-label]="'Novedad de solo lectura ' + t.codigo + ': ' + t.nombre"
                      [style.background-color]="t.bgHex"
                      [style.color]="t.textHex"
                      [style.border-color]="t.borderHex"
                      [title]="construirTooltipPaleta(t)">
                      <span class="chip-code">{{ t.codigo }}</span>
                    </span>
                  }
                </div>
              }
            </div>
          </div>

          <div class="palette-mode-actions">
            <button
              type="button"
              class="btn-palette-toggle"
              [attr.aria-pressed]="false"
              (click)="alternarPaletaDetallada()"
              title="Cambiar a vista extendida con descripción y franja horaria de cada turno">
              ↓ Vista extendida
            </button>
            <button
              type="button"
              class="btn-shortcuts-help"
              [class.active]="mostrarGuiaAtajos"
              [attr.aria-expanded]="mostrarGuiaAtajos"
              aria-label="Ver guía de atajos de teclado"
              (click)="alternarGuiaAtajos()"
              title="Ver guía de atajos de teclado de este servicio">
              ⌨️
            </button>
            <div class="undo-redo-cluster">
              <button
                type="button"
                aria-label="Deshacer último cambio"
                class="btn-undo-action"
                (click)="deshacerUltimaAccion.emit()"
                [disabled]="pilaDeshacer.length === 0"
                title="Deshacer último cambio (Ctrl + Z)">
                ↩️
              </button>
              <button
                type="button"
                aria-label="Rehacer cambio revertido"
                class="btn-undo-action"
                (click)="rehacerUltimaAccion.emit()"
                [disabled]="pilaRehacer.length === 0"
                title="Rehacer cambio revertido (Ctrl + Y)">
                ↪️
              </button>
            </div>
          </div>
        </div>
      } @else {
        <div
          class="palette-detail-panel"
          role="region"
          aria-label="Paleta extendida de herramientas y turnos">
          <div class="palette-detail-left-tools">
            <button
              type="button"
              class="detail-tool-card pointer-tool"
              [class.selected]="turnoPincelActivo === 'POINTER'"
              [attr.aria-pressed]="turnoPincelActivo === 'POINTER'"
              (click)="seleccionarPincel.emit('POINTER')"
              title="Puntero: Navegar e inspeccionar celdas (Teclas 1–9, 0 = Libre o escribe el código del turno)">
              <span class="detail-tool-title">👆 Puntero</span>
            </button>
            <button
              type="button"
              class="detail-tool-card eraser-tool"
              [class.selected]="turnoPincelActivo === ''"
              [attr.aria-pressed]="turnoPincelActivo === ''"
              draggable="true"
              (dragstart)="onDragStartPaleta('', $event)"
              (click)="seleccionarPincel.emit('')"
              title="Borrador: Limpiar turno asignado (Supr / Espacio)">
              <span class="detail-tool-title">🧽 Borrar</span>
            </button>
          </div>

          <div class="palette-detail-groups">
            @if (turnosDiurnos.length > 0) {
              <div class="detail-family-group group-diurno" aria-label="Turnos diurnos">
                <div class="detail-cards-wrap">
                  @for (t of turnosDiurnos; track t.codigo) {
                    <button
                      type="button"
                      class="shift-detail-card"
                      [class.selected]="turnoPincelActivo === t.codigo"
                      [class.has-key-hint]="obtenerAtajoTurno(t.codigo) !== null"
                      [attr.aria-pressed]="turnoPincelActivo === t.codigo"
                      [style.background-color]="mezclarConBlanco(t.bgHex, 0.48, '#f8fafc')"
                      [style.border-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')"
                      draggable="true"
                      (dragstart)="onDragStartPaleta(t.codigo, $event)"
                      (click)="seleccionarPincel.emit(t.codigo)"
                      [title]="construirTooltipPaleta(t)">
                      <span
                        class="detail-code-badge"
                        [style.background-color]="t.bgHex"
                        [style.color]="t.textHex"
                        [style.border-right-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')">
                        {{ t.codigo }}
                      </span>
                      <span class="detail-card-body">
                        <span class="detail-name">{{ t.nombre }}</span>
                        <span class="detail-schedule">{{ obtenerSubtextoHorarioPaleta(t) }}</span>
                      </span>
                      @if (obtenerAtajoTurno(t.codigo); as atajo) {
                        <kbd class="detail-key-hint" [attr.aria-label]="'Atajo tecla ' + atajo">{{ atajo }}</kbd>
                      }
                    </button>
                  }
                </div>
              </div>
            }

            @if (turnosGuardiasNoches.length > 0) {
              <div class="detail-family-group group-guardia" aria-label="Guardias y noches">
                <div class="detail-cards-wrap">
                  @for (t of turnosGuardiasNoches; track t.codigo) {
                    <button
                      type="button"
                      class="shift-detail-card is-heavy"
                      [class.selected]="turnoPincelActivo === t.codigo"
                      [class.has-key-hint]="obtenerAtajoTurno(t.codigo) !== null"
                      [attr.aria-pressed]="turnoPincelActivo === t.codigo"
                      [style.background-color]="mezclarConBlanco(t.bgHex, 0.48, '#f8fafc')"
                      [style.border-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')"
                      draggable="true"
                      (dragstart)="onDragStartPaleta(t.codigo, $event)"
                      (click)="seleccionarPincel.emit(t.codigo)"
                      [title]="construirTooltipPaleta(t)">
                      <span
                        class="detail-code-badge"
                        [style.background-color]="t.bgHex"
                        [style.color]="t.textHex"
                        [style.border-right-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')">
                        {{ t.codigo }}
                      </span>
                      <span class="detail-card-body">
                        <span class="detail-name">{{ t.nombre }}</span>
                        <span class="detail-schedule">{{ obtenerSubtextoHorarioPaleta(t) }}</span>
                      </span>
                      @if (obtenerAtajoTurno(t.codigo); as atajo) {
                        <kbd class="detail-key-hint" [attr.aria-label]="'Atajo tecla ' + atajo">{{ atajo }}</kbd>
                      }
                    </button>
                  }
                </div>
              </div>
            }

            @if (turnosDescansos.length > 0) {
              <div class="detail-family-group group-descanso" aria-label="Descansos y banco de horas">
                <div class="detail-cards-wrap">
                  @for (t of turnosDescansos; track t.codigo) {
                    <button
                      type="button"
                      class="shift-detail-card"
                      [class.selected]="turnoPincelActivo === t.codigo"
                      [class.has-key-hint]="obtenerAtajoTurno(t.codigo) !== null"
                      [attr.aria-pressed]="turnoPincelActivo === t.codigo"
                      [style.background-color]="mezclarConBlanco(t.bgHex, 0.48, '#f8fafc')"
                      [style.border-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')"
                      draggable="true"
                      (dragstart)="onDragStartPaleta(t.codigo, $event)"
                      (click)="seleccionarPincel.emit(t.codigo)"
                      [title]="construirTooltipPaleta(t)">
                      <span
                        class="detail-code-badge"
                        [style.background-color]="t.bgHex"
                        [style.color]="t.textHex"
                        [style.border-right-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')">
                        {{ t.codigo }}
                      </span>
                      <span class="detail-card-body">
                        <span class="detail-name">{{ t.nombre }}</span>
                        <span class="detail-schedule">{{ obtenerSubtextoHorarioPaleta(t) }}</span>
                      </span>
                      @if (obtenerAtajoTurno(t.codigo); as atajo) {
                        <kbd class="detail-key-hint" [attr.aria-label]="'Atajo tecla ' + atajo">{{ atajo }}</kbd>
                      }
                    </button>
                  }
                </div>
              </div>
            }

            @if (turnosAusencias.length > 0) {
              <div
                class="detail-family-group group-ausencia"
                title="Novedades oficiales sincronizadas desde Intranet (Solo lectura)">
                <span class="ausencia-lock-icon" aria-hidden="true">🔒</span>
                <div class="detail-cards-wrap ausencia-mini-wrap">
                  @for (t of turnosAusencias; track t.codigo) {
                    <span
                      class="ausencia-mini-badge is-readonly-ausencia"
                      [style.background-color]="t.bgHex"
                      [style.color]="t.textHex"
                      [style.border-color]="mezclarColores(t.borderHex, t.textHex, 0.45, '#94a3b8')"
                      [title]="construirTooltipPaleta(t)">
                      {{ t.codigo }}
                    </span>
                  }
                </div>
              </div>
            }
          </div>

          <div class="palette-detail-actions">
            <button
              type="button"
              class="btn-palette-toggle active"
              [attr.aria-pressed]="true"
              (click)="alternarPaletaDetallada()"
              title="Volver a la paleta compacta de 1 fila">
              ↑ Vista compacta
            </button>
            <div class="palette-detail-actions-row">
              <button
                type="button"
                class="btn-shortcuts-help"
                [class.active]="mostrarGuiaAtajos"
                [attr.aria-expanded]="mostrarGuiaAtajos"
                aria-label="Ver guía de atajos de teclado"
                (click)="alternarGuiaAtajos()"
                title="Ver guía de atajos de teclado de este servicio">
                ⌨️
              </button>
              <div class="undo-redo-cluster">
                <button
                  type="button"
                  aria-label="Deshacer último cambio"
                  class="btn-undo-action"
                  (click)="deshacerUltimaAccion.emit()"
                  [disabled]="pilaDeshacer.length === 0"
                  title="Deshacer último cambio (Ctrl + Z)">
                  ↩️
                </button>
                <button
                  type="button"
                  aria-label="Rehacer cambio revertido"
                  class="btn-undo-action"
                  (click)="rehacerUltimaAccion.emit()"
                  [disabled]="pilaRehacer.length === 0"
                  title="Rehacer cambio revertido (Ctrl + Y)">
                  ↪️
                </button>
              </div>
            </div>
          </div>
        </div>
      }

      @if (mostrarGuiaAtajos) {
        <div class="shortcuts-guide-backdrop" (click)="cerrarGuiaAtajos()" aria-hidden="true"></div>
        <div class="shortcuts-guide-popover" role="dialog" aria-label="Guía de atajos de teclado">
          <div class="sg-header">
            <div class="sg-title-group">
              <span aria-hidden="true">⌨️</span>
              <strong>Atajos de teclado</strong>
              @if (servicioActual) {
                <span class="sg-service-pill">{{ servicioActual.codigo }}</span>
              }
            </div>
            <button
              type="button"
              class="sg-close-btn"
              aria-label="Cerrar guía de atajos"
              (click)="cerrarGuiaAtajos()">
              ✕
            </button>
          </div>

          <div class="sg-section">
            <div class="sg-section-title">Teclas numéricas de este servicio (orden de la paleta)</div>
            @if (mapaAtajosPaleta.items.length > 0) {
              <div class="sg-shifts-grid">
                @for (item of mapaAtajosPaleta.items; track item.tecla) {
                  <div class="sg-shift-item">
                    <kbd class="sg-kbd">{{ item.tecla }}</kbd>
                    <span
                      class="sg-shift-code"
                      [style.background-color]="item.bgHex"
                      [style.color]="item.textHex"
                      [style.border-color]="item.borderHex">
                      {{ item.codigo }}
                    </span>
                    <span class="sg-shift-name" [title]="item.nombre">{{ item.nombre }}</span>
                  </div>
                }
              </div>
            } @else {
              <div class="sg-empty">No hay turnos editables habilitados en este servicio.</div>
            }
          </div>

          <div class="sg-section sg-typeahead-note">
            <div class="sg-section-title">Escritura directa por código (tipo Excel)</div>
            <p>
              Con una celda seleccionada, escribe directamente cualquier código habilitado
              (ej. <kbd class="sg-kbd-inline">M8</kbd>, <kbd class="sg-kbd-inline">N12</kbd>,
              <kbd class="sg-kbd-inline">LE</kbd>, <kbd class="sg-kbd-inline">S</kbd>,
              <kbd class="sg-kbd-inline">L</kbd>). Si solo hay una coincidencia se aplica al instante; si hay varias,
              continúa escribiendo o confirma con <kbd class="sg-kbd-inline">Enter</kbd>.
            </p>
          </div>

          <div class="sg-section">
            <div class="sg-section-title">Navegación y edición</div>
            <div class="sg-nav-grid">
              <div class="sg-nav-item"><kbd class="sg-kbd">↑↓←→</kbd><span>Mover celda</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">Tab</kbd> / <kbd class="sg-kbd">Enter</kbd><span>Siguiente día / fila</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">Inicio</kbd> / <kbd class="sg-kbd">Fin</kbd><span>Día 1 / último día</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">Supr</kbd> / <kbd class="sg-kbd">Espacio</kbd><span>Borrar turno</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">F2</kbd><span>Inspector de celda</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">Esc</kbd><span>Quitar selección</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">Ctrl+Z</kbd> / <kbd class="sg-kbd">Ctrl+Y</kbd><span>Deshacer / Rehacer</span></div>
              <div class="sg-nav-item"><kbd class="sg-kbd">Ctrl</kbd>+Arrastrar<span>Clonar celda</span></div>
            </div>
          </div>
        </div>
      }
    </section>

    <!-- ALERTA DE EMPRESAS CONTRATANTES PENDIENTES DE CONFIRMAR REGLAS -->
    @if (empresasPendientes.length > 0) {
      <div class="empresas-pendientes-cuadrante-banner" role="alert">
        <div class="epc-left">
          <span aria-hidden="true">⚠️</span>
          <div>
            <strong>
              {{ empresasPendientes.length }} empresa(s) contratante(s) con reglas normativas pendientes de confirmar:
            </strong>
            <span>
              @for (ep of empresasPendientes; track ep.id; let last = $last) {
                {{ ep.nombre }} ({{ ep.codigo }})@if (!last) {, }
              }
            </span>
            <small>— El cierre de nómina (<code>CERRADO_NOMINA</code>) permanecerá bloqueado hasta confirmar sus reglas.</small>
          </div>
        </div>
        @if (!esCoordinador) {
          <button
            type="button"
            class="btn-configurar-empresas"
            (click)="irAConfigurarEmpresas.emit()">
            ⚙️ Configurar Empresas
          </button>
        }
      </div>
    }

    <!-- MATRIZ DEL CUADRANTE MENSUAL -->
    @if (clonandoConCtrl) {
      <div class="floating-clone-badge">
        📋 <span>Clonando turno: <strong>{{ turnoClonandoConCtrl || 'Vacío (Borrador)' }}</strong></span>
      </div>
    }
    @if (bufferTecladoEstado) {
      <div class="floating-typeahead-badge" role="status" aria-live="polite">
        <span aria-hidden="true">⌨️</span>
        <span>Escribiendo <kbd>{{ bufferTecladoEstado.texto }}</kbd></span>
        <span class="typeahead-sep">→</span>
        <span class="typeahead-options">
          @for (op of bufferTecladoEstado.opciones; track op) {
            <span class="typeahead-option-chip">{{ op }}</span>
          }
        </span>
      </div>
    }

    <div
      #gridContainer
      class="grid-container"
      [class.ctrl-pressed]="teclaCtrlPresionada"
      [class.is-cloning]="clonandoConCtrl"
      (dragover)="onGridDragOver($event)"
      (dragleave)="onGridDragLeave($event)"
      (drop)="onGridDrop($event)"
      (mousemove)="onGridMouseMove($event)"
      (mouseleave)="onGridMouseLeave()">
      <table class="schedule-matrix">
        <thead>
          <tr>
            <th class="col-sticky-emp">
              <div class="col-emp-header">
                <span>Colaborador</span>
                @if (estadoCuadrante !== 'CERRADO_NOMINA') {
                  <button
                    type="button"
                    class="btn-apoyo-header-icon"
                    aria-label="Traer personal de apoyo de otros servicios"
                    (click)="abrirModalRotacion.emit()"
                    title="Solicitar o traer personal de apoyo homólogo de otros servicios">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                      <circle cx="8.5" cy="7" r="4"/>
                      <line x1="20" y1="8" x2="20" y2="14"/>
                      <line x1="23" y1="11" x2="17" y2="11"/>
                    </svg>
                  </button>
                }
              </div>
            </th>
            <th class="col-meta-efectiva" title="Meta Mensual Efectiva (Horas contratadas del mes descontando días hábiles exonerados por vacaciones, incapacidades o licencias)">Meta<br>Efec.</th>
            <th class="col-empalme" title="Último turno del mes anterior (Protección de Empalme)">Emp.<br>Ant</th>
            @for (d of diasDelMes; track d.dia) {
              <th
                class="col-day"
                [class.col-hovered]="celdaGuiaLaser?.dia === d.dia"
                [class.col-week-end]="d.esDomingo"
                [class.is-saturday]="d.esSabado"
                [class.is-sunday]="d.esDomingo"
                [class.is-holiday]="!!d.festivo"
                [class.is-today]="!!d.esHoy"
                [title]="(d.esHoy ? '📍 HOY • ' : '') + (d.festivo ? '🇨🇴 FESTIVO: ' + d.festivo.nombre + ' (+' + pct(normativa.recargos.dominical) + ' Recargo)' : (d.esDomingo ? 'Domingo (+' + pct(normativa.recargos.dominical) + ' Recargo)' : (d.esSabado ? 'Sábado' : 'Día Ordinario')))">
                <div class="day-number">{{ d.dia }}</div>
                <div class="day-letter">{{ d.letraDia }}</div>
                @if (d.festivo) {
                  <div class="holiday-dot">🇨🇴</div>
                }
              </th>
            }
            <th class="col-summary" [title]="'Horas Reales Programadas vs Meta Mensual por Días Hábiles (' + resumenRegimenesCuadrante + ')'">Horas<br>Mes</th>
            <th class="col-summary col-recargo" title="Horas Ordinarias Diurnas en días hábiles (Lun–Sáb no festivo)">HOD</th>
            <th class="col-summary col-recargo" title="Horas Ordinarias Nocturnas en días hábiles según ventana nocturna y recargo de cada empresa">HON<br>{{ pct(normativa.recargos.nocturno) }}</th>
            <th class="col-summary col-recargo" title="Horas Dominicales/Festivas Diurnas según recargo de cada empresa (100% Dec. 1042 o gradual Ley 2466)">HDFD<br>Dom/Fest</th>
            <th class="col-summary col-recargo" title="Horas Dominicales/Festivas Nocturnas acumuladas según recargo de cada empresa">HDFN<br>Noct.D/F</th>
            <th class="col-summary" title="Saldo Arrastrado del Mes Anterior">Banco<br>Ant.</th>
            <th class="col-summary" title="Diferencia del Mes (Trabajadas - Contrato - Amortizadas COMP)">Mov.<br>Mes</th>
            <th class="col-summary col-banco-final" title="Nuevo Saldo Acumulado Continuo (Pasa al siguiente mes)">Nuevo<br>Banco</th>
            <th class="col-summary" title="Recargos Nocturnos (HON+HDFN) y Domingos/Festivos">Noches /<br>Dom-Fest</th>
          </tr>
        </thead>

        <tbody>
          @for (fila of filasCuadrante; track fila.empleado.id) {
            <tr
              [class.row-rotacion]="fila.esPersonalRotado"
              [class.row-hovered]="celdaGuiaLaser?.empId === fila.empleado.id">
              <!-- Info del Empleado (una sola línea) -->
              <td class="col-sticky-emp" [title]="fila.empleado.nombre + ' • ' + fila.empleado.categoria + ' (' + (fila.horasSemanalesAplicadas ?? 42) + 'h/sem)'">
                <div class="emp-cell">
                  <span class="emp-index">{{ $index + 1 }}</span>
                  <span class="emp-name">{{ fila.empleado.nombre }}</span>
                  @if (fila.esPersonalRotado) {
                    <span
                      class="badge-rotado"
                      [title]="'Personal de apoyo adscrito a: ' + (fila.servicioOrigenNombre || 'Servicio Hermano')">
                      🔄 {{ fila.servicioOrigenCodigo || 'APOYO' }}
                    </span>
                    <button
                      type="button"
                      aria-label="Quitar personal de apoyo"
                      class="btn-quitar-rotado"
                      (click)="quitarPersonalApoyo.emit(fila.empleado.id)"
                      title="Quitar este colaborador del personal de apoyo">
                      ✕
                    </button>
                  }
                </div>
              </td>

              <!-- Meta Efectiva del Mes -->
              <td
                class="col-meta-efectiva font-mono"
                [class.is-prorrateada]="(fila.horasExoneradas || 0) > 0"
                [title]="construirTooltipMetaEfectiva(fila)">
                <span class="meta-efectiva-val">{{ fila.horasContratadasEfectivas ?? fila.empleado.horasContratoMes }}</span>
              </td>

              <!-- Empalme Mes Anterior -->
              <td class="col-empalme">
                <span class="empalme-badge" [attr.data-code]="fila.empleado.ultimoTurnoMesPrevio">
                  {{ fila.empleado.ultimoTurnoMesPrevio || '-' }}
                </span>
              </td>

              <!-- Celdas de los días 1..30/31 -->
              @for (d of diasDelMes; track d.dia) {
                @let celda = fila.celdas[d.dia];
                @let cfg = obtenerConfigTurno(celda?.codigo || '');
                @let conflictos = obtenerConflictosCelda(fila.empleado.id, d.dia);
                @let esCeldaEspejo = esTurnoOtroServicio(celda);
                @let brkInfo = !esCeldaEspejo ? obtenerInfoBreakCelda(d.dia, celda, cfg) : null;

                <td
                  [id]="'celda-' + fila.empleado.id + '-' + d.dia"
                  class="matrix-cell"
                  tabindex="0"
                  [class.cell-focused]="celdaEnfocada?.empId === fila.empleado.id && celdaEnfocada?.dia === d.dia"
                  [class.cell-hovered]="celdaHovered?.empId === fila.empleado.id && celdaHovered?.dia === d.dia"
                  [class.cell-col-guide]="celdaGuiaLaser?.dia === d.dia"
                  [class.cell-week-end]="d.esDomingo"
                  [class.cell-saturday]="d.esSabado"
                  [class.cell-sunday]="d.esDomingo"
                  [class.cell-holiday]="!!d.festivo"
                  [class.cell-conflict]="conflictos.length > 0"
                  [class.cell-locked]="esCeldaBloqueada(celda?.codigo, cfg)"
                  [class.cell-pinned]="!!celda?.fijada && !esCeldaBloqueada(celda?.codigo, cfg)"
                  [class.cell-mirror-other-service]="esCeldaEspejo"
                  [class.shift-heavy]="!esCeldaEspejo && cfg && (cfg.horasOrdinarias >= 12 || cfg.codigo === 'G24' || cfg.codigo === 'N12' || cfg.codigo === 'D12')"
                  [class.shift-24]="!esCeldaEspejo && (celda?.codigo === 'G24' || (cfg && cfg.horasOrdinarias >= 24))"
                  (mousedown)="iniciarPintadoCelda.emit({ empId: fila.empleado.id, dia: d.dia, event: $event })"
                  (contextmenu)="onCeldaContextMenu($event, fila.empleado.id, d.dia)"
                  (mouseenter)="onCeldaMouseEnter(fila.empleado.id, d.dia)"
                  (dragover)="onCeldaDragOver($event)"
                  (drop)="onCeldaDrop($event, fila.empleado.id, d.dia)"
                  (keydown)="onCeldaKeyDown($event, fila.empleado.id, d.dia)"
                  [title]="construirTooltipCelda(fila.empleado, d, celda, conflictos)">
                  @if (brkInfo?.enAlerta) {
                    <span class="break-overlap-corner" aria-hidden="true"></span>
                  }

                  <div
                    class="cell-inner"
                    [class.has-shift]="!!celda?.codigo"
                    [class.shift-pill]="!!celda?.codigo && !esCeldaEspejo"
                    [class.cell-mirror-other-service]="esCeldaEspejo"
                    [class.shift-heavy]="!esCeldaEspejo && cfg && (cfg.horasOrdinarias >= 12 || cfg.codigo === 'G24' || cfg.codigo === 'N12' || cfg.codigo === 'D12')"
                    [class.shift-24]="!esCeldaEspejo && (celda?.codigo === 'G24' || (cfg && cfg.horasOrdinarias >= 24))"
                    [style.background-color]="esCeldaEspejo ? '' : (cfg ? cfg.bgHex : '')"
                    [style.color]="esCeldaEspejo ? '' : (cfg ? cfg.textHex : '')"
                    [style.border-color]="esCeldaEspejo ? '' : (cfg ? cfg.borderHex : '')">
                    @if (esCeldaEspejo) {
                      <div class="mirror-cell-content">
                        <span class="mirror-srv-code">📍{{ obtenerCodigoServicio(celda?.servicioEjecutorId) }}</span>
                        <span class="mirror-shift-code">{{ celda?.codigo }}</span>
                      </div>
                      @if (celda?.fijada) {
                        <span class="pin-mini-tag" title="📌 Celda fijada en el servicio ejecutor">📌</span>
                      }
                      @if (celda?.nota) {
                        <span class="nota-mini-tag" [title]="'💬 Nota: ' + celda?.nota">💬</span>
                      }
                    } @else {
                      <span class="cell-code">{{ celda?.codigo || '' }}</span>
                      @if (esCeldaBloqueada(celda?.codigo, cfg)) {
                        <span class="lock-mini-tag" title="Bloqueado por novedad oficial Intranet">🔒</span>
                      } @else if (celda?.fijada) {
                        <span class="pin-mini-tag" title="📌 Celda fijada contra autocompletar, limpiar, pintado accidental y permutas">📌</span>
                      }
                      @if (celda?.esRotacion && celda?.codigo && celda?.codigo !== 'L') {
                        <span class="rotacion-mini-tag" title="Turno de apoyo ejecutado en este servicio">🔄</span>
                      }
                      @if ((celda?.horasAdicionalesAprobadas || 0) > 0) {
                        <span class="extra-mini-tag" [title]="'+' + celda?.horasAdicionalesAprobadas + 'h adicionales aprobadas por supervisión'">
                          +{{ celda?.horasAdicionalesAprobadas }}h⚡
                        </span>
                      }
                      @if ((celda?.solicitudesPendientesCount || 0) > 0) {
                        <span class="extra-pend-mini-tag" title="Reporte de tiempo adicional pendiente de revisión">⏳</span>
                      }
                      @if (celda?.nota) {
                        <span class="nota-mini-tag" [title]="'💬 Nota: ' + celda?.nota">💬</span>
                      }
                    }
                  </div>
                </td>
              }

              <!-- Totales, Desglose de Recargos y Banco de Horas por Colaborador -->
              <td class="col-summary font-mono" [title]="construirTooltipHorasMes(fila)">
                <div>
                  <strong>{{ fila.horasTrabajadas }}</strong><span class="sub-contract">/{{ fila.horasContratadasEfectivas ?? fila.empleado.horasContratoMes }}</span>
                </div>
                @if ((fila.horasAdicionalesAprobadas || 0) > 0) {
                  <div class="multi-srv-hours-badge" [title]="'Incluye +' + fila.horasAdicionalesAprobadas + 'h adicionales aprobadas (recargos integrados en HOD/HON/HDFD/HDFN y hora ordinaria en Banco de Horas)'">
                    +{{ fila.horasAdicionalesAprobadas }}h ⚡
                  </div>
                }
                @if (fila.horasOtrosServicios > 0) {
                  <div class="multi-srv-hours-badge">
                    {{ fila.horasLocales }}h aquí · {{ fila.horasOtrosServicios }}h apoyo
                  </div>
                }
              </td>

              <td class="col-summary col-recargo font-mono" [title]="'Horas Ordinarias Diurnas en días hábiles (' + (fila.empresaNombre || 'Empresa') + ')'">
                {{ fila.hod }}h
              </td>

              <td class="col-summary col-recargo font-mono" [title]="'Horas Ordinarias Nocturnas (' + (fila.empresaNombre || 'Empresa') + ': Recargo ' + pct(fila.recargos?.nocturno ?? normativa.recargos.nocturno) + ')'">
                {{ fila.hon }}h
              </td>

              <td class="col-summary col-recargo font-mono" [title]="'Horas Dominicales/Festivas Diurnas (' + (fila.empresaNombre || 'Empresa') + ': Recargo ' + pct(fila.recargos?.dominical ?? normativa.recargos.dominical) + ')'">
                {{ fila.hdfd }}h
              </td>

              <td class="col-summary col-recargo font-mono" [title]="'Horas Dominicales/Festivas Nocturnas (' + (fila.empresaNombre || 'Empresa') + ': Recargo ' + pct(fila.recargos?.nocturnoDominical ?? normativa.recargos.nocturnoDominical) + ')'">
                {{ fila.hdfn }}h
              </td>

              <td class="col-summary font-mono">
                <span class="banco-pill" [class.pos]="fila.empleado.saldoBancoAnterior > 0" [class.neg]="fila.empleado.saldoBancoAnterior < 0">
                  {{ formatearSigno(fila.empleado.saldoBancoAnterior) }}h
                </span>
              </td>

              <td class="col-summary font-mono">
                <span [class.text-pos]="fila.diferenciaMes > 0" [class.text-neg]="fila.diferenciaMes < 0">
                  {{ formatearSigno(fila.diferenciaMes) }}h
                </span>
                @if (fila.horasAmortizadasComp > 0) {
                  <span class="comp-note" title="Horas descontadas del banco por turno COMP">C-{{ fila.horasAmortizadasComp }}</span>
                }
              </td>

              <td class="col-summary col-banco-final font-mono">
                <span
                  class="banco-badge-final"
                  [class.status-ok]="fila.nuevoSaldoBanco >= semaforo.ATENCION_NEG && fila.nuevoSaldoBanco <= semaforo.ATENCION_POS"
                  [class.status-warn]="(fila.nuevoSaldoBanco > semaforo.ATENCION_POS && fila.nuevoSaldoBanco <= semaforo.CRITICO_POS) || (fila.nuevoSaldoBanco < semaforo.ATENCION_NEG && fila.nuevoSaldoBanco >= semaforo.CRITICO_NEG)"
                  [class.status-danger]="fila.nuevoSaldoBanco > semaforo.CRITICO_POS || fila.nuevoSaldoBanco < semaforo.CRITICO_NEG">
                  {{ formatearSigno(fila.nuevoSaldoBanco) }}h
                </span>
              </td>

              <td class="col-summary">
                <div class="equity-counts">
                  <span title="Turnos de Noche en el mes">🌙 {{ fila.conteoNoches }}</span>
                  <span [title]="'Domingos laborados: ' + (fila.conteoDomingos ?? fila.conteoDomFest) + ' (≥3 causa compensatorio dominical) • Dom+Fest: ' + fila.conteoDomFest">
                    ☀️ {{ fila.conteoDomFest }}@if (fila.conteoDomingos !== undefined && fila.conteoDomingos !== fila.conteoDomFest) { <small class="dom-sub-count">({{ fila.conteoDomingos }}d)</small> }
                  </span>
                  @if (fila.causaCompensatorioDominical) {
                    <span class="comp-dom-tag" [title]="'Laboró ' + (fila.conteoDomingos ?? fila.conteoDomFest) + ' domingos (≥3): Causa 1 día compensatorio dominical'">🏅</span>
                  }
                </div>
              </td>
            </tr>
          }
        </tbody>

        <!-- FOOTER CUADRANTE DE COBERTURAS POR TURNO OPERATIVO (ESQUEMA B) + RESUMEN DÍA/NOCHE COLAPSABLE -->
        <tfoot>
          <tr class="coverage-quad-header-row">
            <td colspan="3" class="col-sticky-emp coverage-quad-title-cell">
              <span>🎯 Cobertura por Turno Operativo</span>
            </td>
            <td [attr.colspan]="diasDelMes.length + 9" class="coverage-quad-meta-cell">
              <div class="cov-quad-bar">
                <div class="cov-kpi-group">
                  <span class="cov-kpi-pill kpi-rojo" title="Celdas por debajo de la meta requerida">
                    🔴 Déficit: {{ resumenCoberturaTurnos?.rojos ?? 0 }}
                  </span>
                  <span class="cov-kpi-pill kpi-verde" title="Celdas que cumplen o superan la meta requerida">
                    🟢 Cumple meta: {{ resumenCoberturaTurnos?.verdes ?? 0 }}
                  </span>
                  @if ((resumenCoberturaTurnos?.excedentes ?? 0) > 0) {
                    <span class="cov-kpi-pill kpi-exceso" title="Personal adicional programado por encima de la meta">
                      +{{ resumenCoberturaTurnos?.excedentes }} excedentes
                    </span>
                  }
                  @if ((resumenSimultaneidadBreaks?.totalAlertas ?? 0) > 0) {
                    <button
                      type="button"
                      class="cov-kpi-pill kpi-break-alerta"
                      [disabled]="estadoCuadrante === 'CERRADO_NOMINA'"
                      (click)="rebalancearBreaksMes.emit()"
                      [title]="construirTooltipAlertasBreaks() + (estadoCuadrante !== 'CERRADO_NOMINA' ? '\n\n⚖️ Clic para balancear automáticamente los traslapes del mes' : '')">
                      ⚠️ {{ resumenSimultaneidadBreaks?.totalAlertas }} traslape(s) break
                    </button>
                  }
                </div>
              </div>
            </td>
          </tr>

          @for (filaCob of (resumenCoberturaTurnos?.filasTurnos || []); track filaCob.codigoTurno) {
            <tr class="coverage-row coverage-turno-row">
              <td
                colspan="3"
                class="col-sticky-emp coverage-label"
                [title]="filaCob.codigoTurno + ' — ' + filaCob.nombreTurno + ' (' + filaCob.horario + ') • Meta requerida: ' + filaCob.esperadoBase + (servicioActual.modalidadDias === 'TODOS_GUARDIA_FDS' ? ' • Domingos y Festivos: ' + filaCob.esperadoDomFest : '')">
                <div class="coverage-turno-label">
                  <span
                    class="mini-shift cov-turno-chip"
                    [style.background-color]="filaCob.colorHex"
                    [style.color]="filaCob.textHex"
                    [style.border-color]="filaCob.borderHex">
                    {{ filaCob.codigoTurno }}
                  </span>
                  <span class="cov-meta-text">
                    {{ filaCob.nombreTurno }} · Meta: <strong>{{ filaCob.esperadoBase }}</strong>
                  </span>
                  @if (servicioActual.modalidadDias === 'TODOS_GUARDIA_FDS') {
                    <span class="coverage-fds-note" title="Meta en Domingos y Festivos">
                      (Dom/Fest: <strong>{{ filaCob.esperadoDomFest }}</strong>)
                    </span>
                  } @else {
                    <span class="coverage-fds-note cov-horario-note">
                      ({{ filaCob.horario }})
                    </span>
                  }
                </div>
              </td>
              @for (d of diasDelMes; track d.dia) {
                @let cell = filaCob.dias[d.dia];
                @if (!cell || cell.cerrado) {
                  <td
                    class="coverage-cell coverage-off"
                    [class.cell-week-end]="d.esDomingo"
                    title="Día no operativo / cerrado según modalidad del servicio">
                    —
                  </td>
                } @else {
                  <td
                    class="coverage-cell"
                    [class.cell-week-end]="d.esDomingo"
                    [class.cov-rojo]="cell.estado === 'ROJO'"
                    [class.cov-amarillo]="cell.estado === 'AMARILLO'"
                    [class.cov-verde]="cell.estado === 'VERDE'"
                    [title]="construirTooltipCoberturaTurno(filaCob, d, cell)">
                    <span class="cov-ratio">{{ cell.programados }}/{{ cell.esperado }}</span>@if (cell.exceso > 0) {<span class="cov-exceso-tag">+{{ cell.exceso }}</span>}
                  </td>
                }
              }
              <td colspan="9" class="coverage-summary-note">
                <strong>{{ filaCob.nombreTurno }}</strong> ({{ filaCob.horario }}) • 🟢 Cumple meta: ≥{{ filaCob.esperadoBase }} · 🔴 Déficit: &lt;{{ filaCob.esperadoBase }}
              </td>
            </tr>
          }
        </tfoot>
      </table>
    </div>
  `,
})
export class PlanificadorCuadranteComponent implements OnDestroy {
  @ViewChild('gridContainer') gridContainerRef?: ElementRef<HTMLDivElement>;

  paletaDetallada = true;
  mostrarGuiaAtajos = false;

  private autoScrollAnimationId: number | null = null;
  private autoScrollVelocidadY = 0;
  private autoScrollVelocidadX = 0;
  @Input() macroprocesos: MacroprocesoInfo[] = [];
  @Input() servicioSeleccionadoId = '';
  @Input() serviciosVisibles: ServicioHospitalario[] = [];
  @Input() servicios: ServicioHospitalario[] = [];
  @Input() mesSeleccionado = 1;
  @Input() anioSeleccionado = Number(hoyColombiaIso().substring(0, 4));
  readonly semaforo = SEMAFORO_BANCO_HORAS;
  @Input() esPeriodoActual = true;
  @Input() estadoCuadrante = 'BORRADOR';
  @Input() autoAvanzarAlTeclear = false;
  @Input() ultimaSincronizacionIntranet = '';
  @Input() sincronizandoNovedades = false;
  @Input() pilaDeshacer: any[] = [];
  @Input() pilaRehacer: any[] = [];
  @Input() esCoordinador = false;
  @Input() turnoPincelActivo = 'POINTER';
  @Input() listaTurnosPaleta: TipoTurnoConfig[] = [];
  @Input() infraccionesActivas: InfraccionNormativa[] = [];
  @Input() clonandoConCtrl = false;
  @Input() turnoClonandoConCtrl: string | null = null;
  @Input() teclaCtrlPresionada = false;
  @Input() bufferTecladoEstado: { texto: string; opciones: string[] } | null = null;
  @Input() diasDelMes: DiaColumna[] = [];
  @Input() celdaEnfocada: { empId: string; dia: number } | null = null;
  @Input() filasCuadrante: any[] = [];
  @Input() catalogoTurnosMap: Record<string, TipoTurnoConfig> = {};
  @Input({ required: true }) servicioActual!: ServicioHospitalario;
  @Input() resumenCoberturaTurnos?: ResumenCoberturaTurnosServicio;
  @Input() resumenSimultaneidadBreaks?: ResumenSimultaneidadBreaksServicio;
  @Input() empresasPendientes: EmpresaContratante[] = [];

  @Output() irAConfigurarEmpresas = new EventEmitter<void>();
  @Output() cambiarServicio = new EventEmitter<string>();
  @Output() navegarMes = new EventEmitter<-1 | 1>();
  @Output() irAMesActual = new EventEmitter<void>();
  @Output() cambiarAutoAvanzar = new EventEmitter<boolean>();
  @Output() sincronizarNovedadesIntranet = new EventEmitter<void>();
  @Output() abrirModalRotacion = new EventEmitter<void>();
  @Output() ejecutarAutocompletarHuecos = new EventEmitter<void>();
  @Output() deshacerUltimaAccion = new EventEmitter<void>();
  @Output() rehacerUltimaAccion = new EventEmitter<void>();
  @Output() limpiarCuadranteCompleto = new EventEmitter<void>();
  @Output() cambiarEstadoCuadrante = new EventEmitter<void>();
  @Output() revertirABorrador = new EventEmitter<void>();
  @Output() exportarExcelNomina = new EventEmitter<void>();
  @Output() seleccionarPincel = new EventEmitter<string>();
  @Output() dragStartPaleta = new EventEmitter<{ codigo: string; event: DragEvent }>();
  @Output() enfocarCelda = new EventEmitter<{ empId: string; dia: number }>();
  @Output() quitarPersonalApoyo = new EventEmitter<string>();
  @Output() iniciarPintadoCelda = new EventEmitter<{ empId: string; dia: number; event: MouseEvent }>();
  @Output() continuarPintadoCelda = new EventEmitter<{ empId: string; dia: number }>();
  @Output() dragOverCelda = new EventEmitter<DragEvent>();
  @Output() dropCelda = new EventEmitter<{ event: DragEvent; empId: string; dia: number }>();
  @Output() keyDownCelda = new EventEmitter<{ event: KeyboardEvent; empId: string; dia: number }>();
  @Output() abrirMenuContextualCelda = new EventEmitter<{
    empId: string;
    dia: number;
    clientX: number;
    clientY: number;
  }>();
  @Output() abrirInspectorCelda = new EventEmitter<{ empId: string; dia: number }>();
  @Output() rebalancearBreaksMes = new EventEmitter<void>();

  celdaHovered: { empId: string; dia: number } | null = null;

  get periodoAbreviado(): string {
    const nombreMes = NOMBRES_MESES[this.mesSeleccionado] || String(this.mesSeleccionado);
    const mesCorto = nombreMes.slice(0, 3);
    return `${mesCorto} ${this.anioSeleccionado}`;
  }

  get tituloPeriodoStepper(): string {
    const nombreMes = NOMBRES_MESES[this.mesSeleccionado] || String(this.mesSeleccionado);
    const base = `${nombreMes} ${this.anioSeleccionado}`;
    if (this.estadoCuadrante === 'PUBLICADO') return `${base} · Publicado oficialmente`;
    if (this.estadoCuadrante === 'CERRADO_NOMINA') return `${base} · Cerrado para nómina`;
    return base;
  }

  get diasHabilesMesResumen(): number {
    const filaConDh = (this.filasCuadrante || []).find((f) => Number.isFinite(Number(f?.diasHabilesMes)));
    if (filaConDh) {
      return Number(filaConDh.diasHabilesMes);
    }
    if (Array.isArray(this.diasDelMes) && this.diasDelMes.length > 0) {
      return this.diasDelMes.filter((d) => !d.esDomingo && !d.festivo).length;
    }
    return contarDiasHabilesMes(
      this.anioSeleccionado,
      this.mesSeleccionado,
      (iso) => Boolean(FestivosColombiaHelper.esFestivo(iso))
    ).diasHabilesMes;
  }

  get tooltipDiasHabilesMes(): string {
    const dh = this.diasHabilesMesResumen;
    const nombreMes = NOMBRES_MESES[this.mesSeleccionado] || String(this.mesSeleccionado);
    return `${dh} días hábiles en ${nombreMes} ${this.anioSeleccionado} (Lun–Sáb excluyendo domingos y festivos)`;
  }

  get horasLaboralesPredominanteResumen(): {
    horas: number;
    horasSemanales: number;
    empresaLabel: string;
    desglose: Array<{ label: string; horas: number; horasSemanales: number; conteo: number }>;
  } {
    const dh = this.diasHabilesMesResumen;
    const filas = this.filasCuadrante || [];
    if (filas.length > 0) {
      const grupos = new Map<
        string,
        { label: string; horas: number; horasSemanales: number; conteo: number }
      >();
      for (const f of filas) {
        const hSem = Number(f.horasSemanalesAplicadas ?? f.empleado?.horasSemanalesAplicadas ?? 42);
        const horasNom = r2(
          Number(f.horasContratadasNominales ?? f.empleado?.horasContratoMes ?? (dh * hSem) / 6)
        );
        const key = `${hSem}::${horasNom}`;
        const label = f.empresaNombre || f.empresaCodigo || `${hSem}h/sem`;
        const prev = grupos.get(key);
        if (prev) {
          prev.conteo++;
        } else {
          grupos.set(key, { label, horas: horasNom, horasSemanales: hSem, conteo: 1 });
        }
      }
      const ordenados = Array.from(grupos.values()).sort((a, b) => b.conteo - a.conteo);
      if (ordenados.length > 0) {
        const top = ordenados[0];
        return {
          horas: top.horas,
          horasSemanales: top.horasSemanales,
          empresaLabel: top.label,
          desglose: ordenados,
        };
      }
    }

    const hSemFallback = this.normativa.jornadaSemanalHoras || 42;
    const horasFallback = r2((dh * hSemFallback) / 6);
    return {
      horas: horasFallback,
      horasSemanales: hSemFallback,
      empresaLabel: `${hSemFallback}h/sem`,
      desglose: [],
    };
  }

  get tooltipHorasLaboralesMes(): string {
    const info = this.horasLaboralesPredominanteResumen;
    const dh = this.diasHabilesMesResumen;
    const base = `Horas laborales del mes: ${info.horas}h (${dh} D.H. · régimen ${info.horasSemanales}h/sem)`;
    if (info.desglose.length <= 1) return base;
    const lineas = info.desglose.map(
      (g, i) => `• ${g.label} (${g.horasSemanales}h/sem): ${g.horas}h (${g.conteo} colab.${i === 0 ? ', predominante' : ''})`
    );
    return `${base}\n${lineas.join('\n')}`;
  }

  alternarPaletaDetallada(): void {
    this.paletaDetallada = !this.paletaDetallada;
  }

  alternarGuiaAtajos(): void {
    this.mostrarGuiaAtajos = !this.mostrarGuiaAtajos;
  }

  cerrarGuiaAtajos(): void {
    this.mostrarGuiaAtajos = false;
  }

  @HostListener('document:keydown.escape')
  onEscapeDocument(): void {
    if (this.mostrarGuiaAtajos) {
      this.mostrarGuiaAtajos = false;
    }
  }

  @HostListener('document:keydown.f2', ['$event'])
  onF2Document(event: KeyboardEvent): void {
    if (!this.celdaEnfocada) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.celdaHovered = null;
    this.abrirInspectorCelda.emit({
      empId: this.celdaEnfocada.empId,
      dia: this.celdaEnfocada.dia,
    });
  }

  get mapaAtajosPaleta(): MapaAtajosPaleta {
    return construirAtajosNumericosPaleta(this.listaTurnosPaleta);
  }

  obtenerAtajoTurno(codigo: string): string | null {
    return this.mapaAtajosPaleta.porCodigo[(codigo || '').toUpperCase()] ?? null;
  }

  mezclarColores(
    hexBase: string | undefined,
    hexMezcla: string | undefined,
    proporcionMezcla: number,
    fallback: string,
  ): string {
    const normalizar = (hex: string | undefined): string | null => {
      const limpio = (hex || '').trim().replace(/^#/, '');
      const full =
        limpio.length === 3
          ? limpio
              .split('')
              .map((c) => c + c)
              .join('')
          : limpio;
      return /^[0-9a-fA-F]{6}$/.test(full) ? full : null;
    };
    const a = normalizar(hexBase);
    const b = normalizar(hexMezcla);
    if (!a && !b) return fallback;
    if (!a || !b) return `#${a || b}`;
    const p = Math.min(1, Math.max(0, proporcionMezcla));
    const r = Math.round(parseInt(a.slice(0, 2), 16) * (1 - p) + parseInt(b.slice(0, 2), 16) * p);
    const g = Math.round(parseInt(a.slice(2, 4), 16) * (1 - p) + parseInt(b.slice(2, 4), 16) * p);
    const bl = Math.round(parseInt(a.slice(4, 6), 16) * (1 - p) + parseInt(b.slice(4, 6), 16) * p);
    return `rgb(${r}, ${g}, ${bl})`;
  }

  mezclarConBlanco(hex: string | undefined, proporcionColor: number, fallback: string): string {
    return this.mezclarColores(hex, '#ffffff', 1 - Math.min(1, Math.max(0, proporcionColor)), fallback);
  }

  obtenerSubtextoHorarioPaleta(t: TipoTurnoConfig): string {
    const horario = (t.horario || '').trim();
    if (t.horasOrdinarias > 0) {
      return horario ? `${horario} · ${t.horasOrdinarias}h` : `${t.horasOrdinarias}h ord.`;
    }
    if (t.esAusencia || esCodigoAusenciaIntranet(t.codigo)) {
      return horario && horario !== '00:00 - 00:00' ? `${horario} · Intranet` : 'Novedad Intranet';
    }
    if (t.descuentaBancoHoras) {
      const amort = obtenerHorasAmortizacionTurno(t);
      return horario && horario !== '00:00 - 00:00'
        ? `${horario} · Banco -${amort}h`
        : `Amortiza ${amort}h banco`;
    }
    if (t.prorrateaMetaContrato) {
      return horario && horario !== '00:00 - 00:00' ? `${horario} · -1 D.H.` : 'Prorratea 1 día hábil';
    }
    return horario && horario !== '00:00 - 00:00' ? horario : 'Descanso no laborado';
  }

  get resumenRegimenesCuadrante(): string {
    const regs = Array.from(
      new Set(
        (this.filasCuadrante || []).map(
          (f) => `${f.empresaCodigo || 'CST'} ${f.horasSemanalesAplicadas ?? 42}h`
        )
      )
    );
    return regs.length > 0 ? regs.join(' / ') : 'Según empresa contratante';
  }

  construirTooltipCoberturaTurno(
    filaCob: FilaCoberturaTurno,
    d: DiaColumna,
    cell: CoberturaTurnoDia
  ): string {
    const estadoTxt =
      cell.estado === 'VERDE'
        ? 'Cumple meta requerida'
        : 'Déficit de cobertura (Bajo meta)';
    const excesoTxt = cell.exceso > 0 ? ` · Exceso: +${cell.exceso}` : '';
    return `${filaCob.codigoTurno} — ${filaCob.nombreTurno} | Día ${d.dia}\nProgramados: ${cell.programados} de ${cell.esperado} requeridos${excesoTxt}\nEstado: ${estadoTxt}`;
  }

  private normativaCache?: { clave: string; valor: ReturnType<typeof resumenNormativoPeriodo> };

  /** Franjas y recargos legales vigentes del periodo visible (Art. 160/168/179 CST, Ley 2466/2025). */
  get normativa(): ReturnType<typeof resumenNormativoPeriodo> {
    const clave = `${this.anioSeleccionado}-${this.mesSeleccionado}`;
    if (!this.normativaCache || this.normativaCache.clave !== clave) {
      this.normativaCache = { clave, valor: resumenNormativoPeriodo(this.anioSeleccionado, this.mesSeleccionado) };
    }
    return this.normativaCache.valor;
  }

  pct(fraccion: number): string {
    return formatearPorcentaje(fraccion);
  }

  /**
   * Un único láser inteligente:
   * - Cuando el puntero está sobre la grilla (`celdaHovered`), el haz láser sigue al puntero.
   * - Cuando el ratón sale de la tabla o se navega por teclado, el haz láser se posa en `celdaEnfocada`.
   */
  get celdaGuiaLaser(): { empId: string; dia: number } | null {
    return this.celdaHovered ?? this.celdaEnfocada;
  }

  get serviciosAgrupadosPorMacroproceso(): Array<{
    macro: { codigo: string; icono: string; nombreCorto: string };
    servicios: ServicioHospitalario[];
  }> {
    const lista = this.serviciosVisibles || [];
    if (!this.macroprocesos || this.macroprocesos.length === 0) {
      return lista.length > 0
        ? [{ macro: { codigo: 'TODOS', icono: '🏥', nombreCorto: 'Servicios' }, servicios: lista }]
        : [];
    }
    return this.macroprocesos
      .map((macro) => ({
        macro,
        servicios: lista.filter(
          (s) => (s.tipoAsistencia || 'URGENCIAS').toUpperCase() === macro.codigo
        ),
      }))
      .filter((g) => g.servicios.length > 0);
  }

  ngOnDestroy(): void {
    this.detenerAutoScroll();
  }

  onCeldaContextMenu(event: MouseEvent, empId: string, dia: number): void {
    event.preventDefault();
    event.stopPropagation();
    this.enfocarCelda.emit({ empId, dia });
    this.abrirMenuContextualCelda.emit({
      empId,
      dia,
      clientX: event.clientX,
      clientY: event.clientY,
    });
  }

  onCeldaMouseEnter(empId: string, dia: number): void {
    this.celdaHovered = { empId, dia };
    this.continuarPintadoCelda.emit({ empId, dia });
  }

  onCeldaKeyDown(event: KeyboardEvent, empId: string, dia: number): void {
    if (event.key === 'F2') {
      event.preventDefault();
      event.stopPropagation();
      this.celdaHovered = null;
      this.abrirInspectorCelda.emit({ empId, dia });
      return;
    }
    this.celdaHovered = null;
    this.keyDownCelda.emit({ event, empId, dia });
  }

  onGridDragOver(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    this.procesarAutoScroll(event.clientY, event.clientX);
  }

  onGridDragLeave(event: DragEvent): void {
    this.detenerAutoScroll();
  }

  onGridDrop(event: DragEvent): void {
    this.detenerAutoScroll();
  }

  onCeldaDragOver(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    this.procesarAutoScroll(event.clientY, event.clientX);
    this.dragOverCelda.emit(event);
  }

  onCeldaDrop(event: DragEvent, empId: string, dia: number): void {
    this.detenerAutoScroll();
    this.dropCelda.emit({ event, empId, dia });
  }

  onGridMouseMove(event: MouseEvent): void {
    if (event.buttons === 1) {
      this.procesarAutoScroll(event.clientY, event.clientX);
    } else if (this.autoScrollVelocidadY !== 0 || this.autoScrollVelocidadX !== 0) {
      this.detenerAutoScroll();
    }
  }

  onGridMouseLeave(): void {
    this.celdaHovered = null;
    this.detenerAutoScroll();
  }

  private procesarAutoScroll(clientY: number, clientX: number): void {
    const el = this.gridContainerRef?.nativeElement;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const threshold = 75; // Zona sensible de 75px en los bordes

    // Detección Vertical
    if (clientY > rect.bottom - threshold && clientY <= rect.bottom + 35) {
      const factor = Math.min(1, Math.max(0.15, (clientY - (rect.bottom - threshold)) / threshold));
      this.autoScrollVelocidadY = Math.round(factor * 20) + 6;
    } else if (clientY < rect.top + threshold && clientY >= rect.top - 35) {
      const factor = Math.min(1, Math.max(0.15, ((rect.top + threshold) - clientY) / threshold));
      this.autoScrollVelocidadY = -(Math.round(factor * 20) + 6);
    } else {
      this.autoScrollVelocidadY = 0;
    }

    // Detección Horizontal
    if (clientX > rect.right - threshold && clientX <= rect.right + 35) {
      const factor = Math.min(1, Math.max(0.15, (clientX - (rect.right - threshold)) / threshold));
      this.autoScrollVelocidadX = Math.round(factor * 20) + 6;
    } else if (clientX < rect.left + threshold && clientX >= rect.left - 35) {
      const factor = Math.min(1, Math.max(0.15, ((rect.left + threshold) - clientX) / threshold));
      this.autoScrollVelocidadX = -(Math.round(factor * 20) + 6);
    } else {
      this.autoScrollVelocidadX = 0;
    }

    if ((this.autoScrollVelocidadY !== 0 || this.autoScrollVelocidadX !== 0) && this.autoScrollAnimationId === null) {
      this.iniciarLoopAutoScroll();
    } else if (this.autoScrollVelocidadY === 0 && this.autoScrollVelocidadX === 0) {
      this.detenerAutoScroll();
    }
  }

  private iniciarLoopAutoScroll(): void {
    const tick = () => {
      const el = this.gridContainerRef?.nativeElement;
      if (!el || (this.autoScrollVelocidadY === 0 && this.autoScrollVelocidadX === 0)) {
        this.detenerAutoScroll();
        return;
      }

      if (this.autoScrollVelocidadY !== 0) {
        el.scrollTop += this.autoScrollVelocidadY;
      }
      if (this.autoScrollVelocidadX !== 0) {
        el.scrollLeft += this.autoScrollVelocidadX;
      }

      this.autoScrollAnimationId = requestAnimationFrame(tick);
    };

    this.autoScrollAnimationId = requestAnimationFrame(tick);
  }

  detenerAutoScroll(): void {
    if (this.autoScrollAnimationId !== null) {
      cancelAnimationFrame(this.autoScrollAnimationId);
      this.autoScrollAnimationId = null;
    }
    this.autoScrollVelocidadY = 0;
    this.autoScrollVelocidadX = 0;
  }

  onDragStartPaleta(codigo: string, event: DragEvent): void {
    this.dragStartPaleta.emit({ codigo, event });
  }

  obtenerConfigTurno(codigo: string): TipoTurnoConfig | undefined {
    return this.catalogoTurnosMap[codigo];
  }

  obtenerConflictosCelda(empId: string, dia: number): InfraccionNormativa[] {
    return this.infraccionesActivas.filter((i) => i.empleadoId === empId && i.dia === dia);
  }

  esCeldaBloqueada(codigo?: string, cfg?: TipoTurnoConfig): boolean {
    return Boolean(cfg ? cfg.esAusencia : esCodigoAusenciaIntranet(codigo));
  }

  obtenerIniciales(nombre: string): string {
    return nombre
      .replace('Dr. ', '')
      .replace('Dra. ', '')
      .replace('Enf. ', '')
      .replace('Lic. ', '')
      .replace('Tec. ', '')
      .replace('Q.F. ', '')
      .replace('Reg. ', '')
      .replace('Bact. ', '')
      .split(' ')
      .slice(0, 2)
      .map((p) => p[0])
      .join('')
      .toUpperCase();
  }

  formatearSigno(valor: number): string {
    return valor > 0 ? `+${valor}` : `${valor}`;
  }

  get turnosDiurnos(): TipoTurnoConfig[] {
    return this.listaTurnosPaleta.filter((t) => this.clasificarFamilia(t) === 'DIURNO');
  }

  get turnosGuardiasNoches(): TipoTurnoConfig[] {
    return this.listaTurnosPaleta.filter((t) => this.clasificarFamilia(t) === 'GUARDIA_NOCHE');
  }

  get turnosDescansos(): TipoTurnoConfig[] {
    return this.listaTurnosPaleta.filter((t) => this.clasificarFamilia(t) === 'DESCANSO');
  }

  get turnosAusencias(): TipoTurnoConfig[] {
    return this.listaTurnosPaleta.filter((t) => this.clasificarFamilia(t) === 'AUSENCIA');
  }

  clasificarFamilia(t: TipoTurnoConfig): 'DIURNO' | 'GUARDIA_NOCHE' | 'DESCANSO' | 'AUSENCIA' {
    return clasificarFamiliaTurnoPaleta(t);
  }

  construirTooltipPaleta(t: TipoTurnoConfig): string {
    const esAusencia = t.esAusencia || esCodigoAusenciaIntranet(t.codigo);
    const partes: string[] = [`${t.codigo} • ${t.nombre} (${t.horario})`];
    if (t.horasOrdinarias > 0) {
      partes.push(`${t.horasOrdinarias}h ordinarias`);
      if (t.horasNocturnas > 0) partes.push(`${t.horasNocturnas}h nocturnas (Recargo ${this.pct(this.normativa.recargos.nocturno)})`);
      if (t.recesoHabilitado) {
        const tandas = obtenerTandasBreakDeTurno(t);
        const tandasTxt = tandas.map((tb) => `${tb.etiqueta || 'T' + tb.orden} ${tb.inicio}–${tb.fin}`).join(', ');
        const modoTxt = t.recesoRemunerado ? 'Pagado' : 'No computable';
        partes.push(`Break [${tandasTxt}] · Máx ${t.recesoMaxSimultaneos || 1} simult. · ${modoTxt}`);
      } else if (t.minutosAlmuerzo && t.minutosAlmuerzo > 0) {
        partes.push(`${t.minutosAlmuerzo}m almuerzo`);
      }
    } else if (esAusencia) {
      partes.push('🔒 Novedad Oficial Intranet (Solo lectura · Sincronizado por RRHH)');
    } else if (t.descuentaBancoHoras) {
      partes.push(`Amortiza ${obtenerHorasAmortizacionTurno(t)}h Banco de Horas`);
    } else if (t.prorrateaMetaContrato) {
      partes.push('📉 Prorratea 1 día hábil de la meta mensual');
    } else {
      partes.push('Descanso no laborado');
    }
    if (!esAusencia) {
      const atajo = this.obtenerAtajoTurno(t.codigo);
      partes.push(
        atajo
          ? `⌨️ Tecla [${atajo}] o escribir "${t.codigo}"`
          : `⌨️ Escribir "${t.codigo}"`,
      );
    }
    return partes.join(' | ');
  }

  obtenerInfoBreakCelda(
    dia: number,
    celda?: CeldaAsignacion,
    cfg?: TipoTurnoConfig
  ): {
    etiqueta: string;
    orden: number;
    inicio: string;
    fin: string;
    asignados: number;
    maxSimultaneos: number;
    enAlerta: boolean;
    mostrarBadge: boolean;
    remunerado: boolean;
  } | null {
    if (!celda?.codigo || !cfg || !cfg.recesoHabilitado || cfg.esAusencia) return null;
    if (this.esTurnoOtroServicio(celda)) return null;

    const tandas = obtenerTandasBreakDeTurno(cfg);
    if (tandas.length === 0) return null;

    const orden = celda.breakTandaOrden ?? tandas[0].orden;
    const tMatch = tandas.find((t) => t.orden === orden) || tandas[0];
    const inicio = celda.breakInicio || tMatch.inicio;
    const fin = celda.breakFin || tMatch.fin;
    const codUpper = celda.codigo.trim().toUpperCase();
    const ocup = this.resumenSimultaneidadBreaks?.ocupacionPorClave?.[`${dia}::${codUpper}::${tMatch.orden}`];
    const maxSimultaneos = ocup?.maxSimultaneos ?? Math.max(1, Number(cfg.recesoMaxSimultaneos || 1));
    const asignados = ocup?.asignados ?? 1;
    const enAlerta = Boolean(ocup ? ocup.enAlerta : asignados > maxSimultaneos);
    const mostrarBadge = Boolean(tandas.length > 1 || enAlerta);

    return {
      etiqueta: tMatch.etiqueta || `T${tMatch.orden}`,
      orden: tMatch.orden,
      inicio,
      fin,
      asignados,
      maxSimultaneos,
      enAlerta,
      mostrarBadge,
      remunerado: Boolean(cfg.recesoRemunerado),
    };
  }

  construirTooltipAlertasBreaks(): string {
    const porDia = this.resumenSimultaneidadBreaks?.alertasPorDia;
    if (!porDia) return '';
    const lineas: string[] = [];
    for (const [diaStr, lista] of Object.entries(porDia)) {
      for (const a of lista) {
        lineas.push(
          `Día ${diaStr} · ${a.codigoTurno} ${a.etiqueta} (${a.inicio}–${a.fin}): ${a.asignados}/${a.maxSimultaneos} simult.`
        );
      }
    }
    const muestra = lineas.slice(0, 6);
    if (lineas.length > 6) {
      muestra.push(`... y ${lineas.length - 6} traslape(s) más.`);
    }
    return `Traslapes de break que exceden el límite simultáneo:\n${muestra.join('\n')}`;
  }

  esTurnoOtroServicio(celda?: CeldaAsignacion): boolean {
    if (!celda || !celda.codigo) return false;
    if (celda.codigo === 'L' || esCodigoExoneracionContrato(celda.codigo)) return false;
    return Boolean(
      celda.servicioEjecutorId &&
        celda.servicioEjecutorId !== this.servicioSeleccionadoId
    );
  }

  obtenerCodigoServicio(servicioId?: string): string {
    if (!servicioId) return 'SRV';
    const srv =
      this.servicios.find((s) => s.id === servicioId) ||
      this.serviciosVisibles.find((s) => s.id === servicioId);
    return srv ? srv.codigo : 'OTRO';
  }

  obtenerNombreServicio(servicioId?: string): string {
    if (!servicioId) return 'Otro Servicio';
    const srv =
      this.servicios.find((s) => s.id === servicioId) ||
      this.serviciosVisibles.find((s) => s.id === servicioId);
    return srv ? srv.nombre : servicioId;
  }

  construirTooltipMetaEfectiva(fila: any): string {
    const nom = fila.horasContratadasNominales ?? fila.empleado.horasContratoMes;
    const metaEf = fila.horasContratadasEfectivas ?? nom;
    const hSem = fila.horasSemanalesAplicadas ?? fila.empleado.horasSemanalesAplicadas ?? 42;
    const dhMes = fila.diasHabilesMes ?? '—';
    const dhPror = fila.diasHabilesProrrateados ?? fila.diasExonerados ?? 0;
    if (dhPror > 0) {
      return `Meta Efectiva: ${metaEf}h (${hSem}h/sem · ${dhMes} días hábiles)\nNominal: ${nom}h − ${fila.horasExoneradas || 0}h exoneradas (${dhPror} día(s) hábil(es) por novedad)`;
    }
    return `Meta Efectiva Mensual: ${metaEf}h (${hSem}h/sem · ${dhMes} días hábiles del mes)`;
  }

  construirTooltipHorasMes(fila: any): string {
    const nom = fila.horasContratadasNominales ?? fila.empleado.horasContratoMes;
    const metaEf = fila.horasContratadasEfectivas ?? nom;
    const hSem = fila.horasSemanalesAplicadas ?? fila.empleado.horasSemanalesAplicadas ?? 42;
    const dhMes = fila.diasHabilesMes ?? '—';
    const dhPror = fila.diasHabilesProrrateados ?? fila.diasExonerados ?? 0;
    const regTxt = `${fila.empresaNombre || 'Régimen'} (${hSem}h/sem · ${dhMes} días hábiles mes)`;
    const base =
      dhPror > 0
        ? `${regTxt}\nTotal Hospital: ${fila.horasTrabajadas}h de ${metaEf}h efectivas (Nominal: ${nom}h menos ${fila.horasExoneradas || 0}h por ${dhPror} día(s) hábil(es) exonerado(s))`
        : `${regTxt}\nTotal Hospital: ${fila.horasTrabajadas}h programadas de ${nom}h de contrato mensual`;
    if (!fila.desgloseServicios || fila.desgloseServicios.length <= 1) {
      if (fila.horasOtrosServicios > 0) {
        return `${base}\n• En este servicio: ${fila.horasLocales}h\n• En otros servicios (Apoyo): ${fila.horasOtrosServicios}h`;
      }
      return base;
    }
    const lineas = fila.desgloseServicios.map(
      (d: { servicioId: string; codigo: string; nombre: string; horas: number }) =>
        `• ${d.nombre} (${d.codigo}): ${d.horas}h${d.servicioId === this.servicioSeleccionadoId ? ' [Actual]' : ''}`
    );
    return `${base}\n${lineas.join('\n')}`;
  }

  construirTooltipCelda(
    emp: EmpleadoHospital,
    d: DiaColumna,
    celda?: CeldaAsignacion,
    conflictos?: InfraccionNormativa[] | InfraccionNormativa
  ): string {
    const encabezado = d.festivo
      ? `${emp.nombre} · Día ${d.dia} · 🇨🇴 ${d.festivo.nombre}`
      : `${emp.nombre} · Día ${d.dia}`;
    const partes: string[] = [encabezado];
    const esEspejo = this.esTurnoOtroServicio(celda);
    const extras: string[] = [];

    if (esEspejo) {
      const nomSrv = this.obtenerNombreServicio(celda?.servicioEjecutorId);
      const codSrv = this.obtenerCodigoServicio(celda?.servicioEjecutorId);
      partes.push(`📍 ${celda?.codigo} en ${nomSrv} (${codSrv}) · Solo lectura`);
    } else if (celda?.codigo) {
      const cfg = this.catalogoTurnosMap[celda.codigo];
      if (cfg) {
        const tieneHorario =
          cfg.horasOrdinarias > 0 &&
          !cfg.esAusencia &&
          Boolean(cfg.horario && cfg.horario !== '00:00 - 00:00');
        partes.push(
          tieneHorario
            ? `${cfg.codigo} · ${cfg.nombre} (${cfg.horario.replace(/\s*-\s*/g, '–')})`
            : `${cfg.codigo} · ${cfg.nombre}`
        );
      } else {
        partes.push(celda.codigo);
      }

      const brkInfo = this.obtenerInfoBreakCelda(d.dia, celda, cfg);
      if (brkInfo) {
        extras.push(
          brkInfo.enAlerta
            ? `🍽️ ${brkInfo.etiqueta} ${brkInfo.inicio}–${brkInfo.fin} · ⚠️ Traslape ${brkInfo.asignados}/${brkInfo.maxSimultaneos}`
            : `🍽️ ${brkInfo.etiqueta} ${brkInfo.inicio}–${brkInfo.fin}`
        );
      }
      if (celda.fijada) {
        extras.push('📌 Fijada');
      }
      if (celda.esRotacion && celda.codigo !== 'L') {
        extras.push('🔄 Apoyo');
      }
    } else {
      partes.push('Sin turno');
      if (celda?.fijada) {
        extras.push('📌 Fijada');
      }
    }

    if (extras.length > 0) {
      partes.push(extras.join(' · '));
    }
    if (celda?.nota) {
      partes.push(`💬 ${celda.nota}`);
    }
    const listaConflictos = Array.isArray(conflictos)
      ? conflictos
      : conflictos
        ? [conflictos]
        : [];
    for (const c of listaConflictos) {
      partes.push(`⚠️ ${c.mensaje}`);
    }
    return partes.join('\n');
  }
}
