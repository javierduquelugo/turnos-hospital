import { Component, EventEmitter, Input, OnChanges, Output, signal, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  CategoriaProfesionalItem,
  EmpleadoHospital,
  MacroprocesoInfo,
  MetaTurnoServicio,
  ModalidadDiasServicio,
  ReglaCargoServicio,
  ServicioHospitalario,
  TipoAsistencia,
  TipoTurnoConfig,
} from '../../models';
import { FestivosColombiaHelper } from '../../festivos-colombia.helper';
import { hoyColombiaIso, r2 } from '../../shared/liquidacion-horas';
import { coincideBusquedaCampos, dividirTerminosBusqueda } from '../../utils/busqueda-texto';

export type PestanaModalServicio = 'GENERAL' | 'PERSONAL' | 'APOYO';

@Component({
  selector: 'app-configuracion-servicios',
  standalone: true,
  imports: [CommonModule, FormsModule],
  styleUrl: './configuracion-servicios.component.css',
  template: `
    <!-- ENCABEZADO PRINCIPAL CON ACCIÓN DE NUEVO SERVICIO -->
    <div class="module-hero-card hero-card-with-action">
      <div class="module-hero-brand">
        <div class="module-hero-icon" aria-hidden="true">🏥</div>
        <div class="module-hero-titles">
          <div class="module-hero-title-row">
            <h2>Gestión de Servicios</h2>
            <span class="module-hero-badge">{{ servicios.length }} servicios</span>
          </div>
          <p class="module-hero-subtitle">
            Configura turnos operativos, meta única de cobertura, coordinadores, personal adscrito y servicios de apoyo.
          </p>
        </div>
      </div>
      <div class="module-hero-actions">
        <button
          type="button"
          class="btn-primary btn-hero-new-srv"
          (click)="abrirModalNuevoServicio()">
          ➕ Nuevo Servicio
        </button>
      </div>
    </div>

    <!-- MÉTRICAS RESUMEN DE SERVICIOS -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-num">{{ servicios.length }}</div>
        <div class="kpi-label">Servicios Configurados</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-num">{{ empleados.length }}</div>
        <div class="kpi-label">Colaboradores Activos</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-num">{{ totalCategoriasUnicas }}</div>
        <div class="kpi-label">Categorías Profesionales</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-num">{{ totalEnlacesApoyo }}</div>
        <div class="kpi-label">Vínculos de Servicios de Apoyo</div>
      </div>
    </div>

    <!-- DIRECTORIO PRINCIPAL DE SERVICIOS CONFIGURADOS -->
    <div class="panel-card">
      <div class="panel-header directorio-panel-header">
        <div class="directorio-title-cluster">
          <h3>📋 Directorio de Servicios</h3>
          <span class="badge-count">{{ serviciosFiltrados.length }} de {{ servicios.length }} Servicios</span>
        </div>
        <div class="directorio-controls-cluster">
          <input
            type="search"
            class="directorio-search-input"
            aria-label="Buscar servicio por código, nombre o coordinador"
            placeholder="🔍 Buscar servicio o coordinador..."
            [ngModel]="busquedaServicio()"
            (ngModelChange)="busquedaServicio.set($event)"
          />
          <select
            class="directorio-macro-select"
            aria-label="Filtrar directorio por Macroproceso"
            [ngModel]="filtroMacroproceso()"
            (ngModelChange)="filtroMacroproceso.set($event)"
            title="Filtrar directorio por Macroproceso del Mapa de Procesos"
          >
            <option value="TODOS">🗺️ Todos los Macroprocesos ({{ servicios.length }})</option>
            @for (m of catalogoMacroprocesos; track m.codigo) {
              <option [value]="m.codigo">{{ m.icono }} {{ m.nombreCorto }} ({{ contarServiciosEnMacroproceso(m.codigo) }})</option>
            }
          </select>
          <button
            type="button"
            class="btn-sm-secondary"
            (click)="expandirTodosLosServicios()"
          >
            {{ serviciosExpandidos().size === servicios.length && servicios.length > 0 ? '▲ Colapsar Personal' : '👥 Desplegar Personal' }}
          </button>
        </div>
      </div>

      <div class="table-responsive">
        <table class="data-table">
          <thead>
            <tr>
              <th>Código</th>
              <th>Nombre del Servicio y Coordinación</th>
              <th>Macroproceso</th>
              <th>Turnos y Metas Operativas</th>
              <th>Personal</th>
              <th>Servicios de Apoyo</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            @for (srv of serviciosFiltrados; track srv.id) {
              <tr>
                <td><strong class="font-mono">{{ srv.codigo }}</strong></td>
                <td>
                  <div class="srv-name-cell">
                    <strong>{{ srv.nombre }}</strong>
                    @let coordsTabla = obtenerCoordinadoresDelServicio(srv);
                    @if (coordsTabla.length > 0) {
                      <div class="srv-cargos-chips">
                        @for (coord of coordsTabla; track coord.id) {
                          <span class="badge-law" [title]="'Coordinador asignado a este servicio (' + coord.documento + ')'">
                            👑 {{ coord.nombre }}
                          </span>
                        }
                      </div>
                    }
                    @if (srv.cargosPermitidos && srv.cargosPermitidos.length > 0) {
                      <div class="srv-cargos-chips">
                        @for (cp of srv.cargosPermitidos; track cp.categoriaId || cp.categoriaNombre) {
                          <span class="badge-cargo-srv">{{ cp.categoriaNombre }}</span>
                        }
                      </div>
                    }
                    @if (srv.permitePermutaEntreCargos) {
                      <div class="srv-permuta-note">🔄 Permuta multi-cargo habilitada</div>
                    }
                  </div>
                </td>
                <td>
                  @let macro = infoMacroproceso(srv.tipoAsistencia);
                  <span class="badge-tipo-asistencia" [title]="macro.nombre">
                    <span aria-hidden="true">{{ macro.icono }}</span>
                    <span>{{ macro.nombreCorto }}</span>
                  </span>
                </td>
                <td>
                  @let turnosSrv = obtenerTurnosConMetaUnificada(srv);
                  @let turnosAbierto = serviciosTurnosExpandidos().has(srv.id);
                  <div class="metas-cell-stack">
                    <button
                      type="button"
                      (click)="alternarDespliegueTurnos(srv.id)"
                      class="btn-personal-toggle btn-turnos-toggle"
                      [class.is-expanded]="turnosAbierto"
                      [attr.aria-expanded]="turnosAbierto"
                      [title]="construirTooltipResumenTurnos(srv, turnosSrv)"
                    >
                      <span>🕒 {{ turnosSrv.length }} {{ turnosSrv.length === 1 ? 'turno' : 'turnos' }}</span>
                      <span class="personal-toggle-arrow">{{ turnosAbierto ? '▲ Ocultar' : '▼ Ver' }}</span>
                    </button>
                    <small class="modalidad-subtext">
                      {{ etiquetaModalidadDias(srv.modalidadDias) }}
                    </small>
                  </div>
                </td>
                <td>
                  <button
                    type="button"
                    (click)="alternarDesplieguePersonal(srv.id)"
                    class="btn-personal-toggle"
                    [class.is-expanded]="serviciosExpandidos().has(srv.id)"
                    [attr.aria-expanded]="serviciosExpandidos().has(srv.id)"
                    [title]="serviciosExpandidos().has(srv.id) ? 'Clic para ocultar el personal' : 'Clic para desplegar el personal de ' + srv.nombre"
                  >
                    <span>👥 {{ srv.empleadosCount || obtenerEmpleadosDelServicio(srv.id).length }}</span>
                    <span class="personal-toggle-arrow">{{ serviciosExpandidos().has(srv.id) ? '▲ Ocultar' : '▼ Ver' }}</span>
                  </button>
                </td>
                <td>
                  <div class="hermanos-tags-wrap">
                    @if (srv.hermanos && srv.hermanos.length > 0) {
                      @for (h of srv.hermanos; track h.id) {
                        <span class="tag-hermano">
                          🔗 {{ h.nombre }} ({{ h.codigo }})
                          <button
                            type="button"
                            class="btn-tag-remove"
                            [attr.aria-label]="'Quitar vínculo de apoyo ' + h.nombre"
                            (click)="desenlazarServicioHermano.emit({ srvId: srv.id, hermanoId: h.id })"
                            title="Quitar vínculo de apoyo"
                          >✕</button>
                        </span>
                      }
                    } @else {
                      <span class="text-muted">Sin apoyo</span>
                    }
                    <button
                      type="button"
                      class="btn-link-apoyo-inline"
                      (click)="editarServicioEnPestana(srv, 'APOYO')"
                      title="Vincular o gestionar servicios de apoyo">
                      + Apoyo
                    </button>
                  </div>
                </td>
                <td>
                  <div class="table-actions-cluster">
                    <button
                      type="button"
                      class="btn-sm-primary"
                      (click)="abrirCuadroServicio.emit(srv.id)"
                      title="Abrir este servicio en el cuadro de turnos"
                    >
                      📅 Cuadro
                    </button>
                    <button
                      type="button"
                      class="btn-action-icon"
                      [attr.aria-label]="'Editar servicio ' + srv.nombre"
                      (click)="editarServicioEnPestana(srv, 'GENERAL')"
                      title="Configurar turnos, metas, personal y apoyo del servicio"
                    >
                      ✏️
                    </button>
                    <button
                      type="button"
                      class="btn-action-icon btn-action-danger"
                      [attr.aria-label]="'Eliminar servicio ' + srv.nombre"
                      (click)="eliminarServicioAutonomo.emit(srv)"
                      [disabled]="(srv.empleadosCount || 0) > 0"
                      [title]="(srv.empleadosCount || 0) > 0 ? 'No se puede eliminar: tiene ' + srv.empleadosCount + ' colaboradores adscritos' : 'Eliminar este servicio'"
                    >
                      🗑️
                    </button>
                  </div>
                </td>
              </tr>

              @if (serviciosTurnosExpandidos().has(srv.id)) {
                @let turnosDetalle = obtenerTurnosConMetaUnificada(srv);
                <tr class="row-personal-desplegado">
                  <td colspan="7" class="row-personal-cell">
                    <div class="personal-drawer-card turnos-drawer-card">
                      <div class="personal-drawer-header">
                        <div class="personal-drawer-title-group">
                          <span class="personal-drawer-icon" aria-hidden="true">🕒</span>
                          <strong class="personal-drawer-title">
                            Turnos y Metas Operativas — {{ srv.nombre }} ({{ srv.codigo }})
                          </strong>
                          <span class="personal-drawer-count-pill">
                            {{ turnosDetalle.length }} {{ turnosDetalle.length === 1 ? 'turno habilitado' : 'turnos habilitados' }}
                          </span>
                          <span class="turnos-drawer-modalidad-pill">
                            {{ etiquetaModalidadDias(srv.modalidadDias) }}
                          </span>
                        </div>
                        <div class="personal-drawer-actions">
                          <button
                            type="button"
                            class="btn-outline btn-plantilla-sm"
                            (click)="editarServicioEnPestana(srv, 'GENERAL')">
                            ✏️ Configurar Turnos y Metas
                          </button>
                        </div>
                      </div>

                      @if (turnosDetalle.length > 0) {
                        <div class="turnos-drawer-grid">
                          @for (item of turnosDetalle; track item.codigo) {
                            <div class="turno-drawer-item" [title]="item.tooltip">
                              <span
                                class="turno-drawer-code"
                                [style.background-color]="item.bgHex"
                                [style.color]="item.textHex"
                                [style.border-color]="item.borderHex">
                                {{ item.codigo }}
                              </span>
                              <div class="turno-drawer-info">
                                <span class="turno-drawer-name">{{ item.nombre }}</span>
                                <span class="turno-drawer-schedule">{{ item.horario }}</span>
                              </div>
                              <div class="turno-drawer-meta">
                                @if (item.tieneMeta) {
                                  <span class="turno-drawer-meta-pill">Meta: <strong>{{ item.metaBase }}</strong>/día</span>
                                  @if (srv.modalidadDias === 'TODOS_GUARDIA_FDS' && item.metaDomFest !== item.metaBase) {
                                    <span class="turno-drawer-df-pill">Dom/Fest: <strong>{{ item.metaDomFest }}</strong></span>
                                  }
                                } @else {
                                  <span class="turno-drawer-nometa-pill">Sin meta</span>
                                }
                              </div>
                            </div>
                          }
                        </div>
                      } @else {
                        <div class="text-muted">Este servicio no tiene turnos operativos configurados.</div>
                      }

                      <div class="turnos-drawer-footnote">
                        ℹ️ Descansos (<code>L</code>, <code>S</code>, <code>COMP</code>) y novedades de ley (<code>VAC</code>, <code>INC</code>, <code>LIC</code>, <code>FAM</code>) están habilitados automáticamente en el cuadro.
                      </div>
                    </div>
                  </td>
                </tr>
              }

              @if (serviciosExpandidos().has(srv.id)) {
                <tr class="row-personal-desplegado">
                  <td colspan="7" class="row-personal-cell">
                    <div class="personal-drawer-card">
                      <div class="personal-drawer-header">
                        <div class="personal-drawer-title-group">
                          <span class="personal-drawer-icon" aria-hidden="true">👥</span>
                          <strong class="personal-drawer-title">
                            Personal Adscrito a {{ srv.nombre }} ({{ srv.codigo }})
                          </strong>
                          <span class="personal-drawer-count-pill">
                            {{ obtenerEmpleadosDelServicio(srv.id).length }} colaboradores
                          </span>
                        </div>
                        <div class="personal-drawer-actions">
                          <button
                            type="button"
                            class="btn-outline btn-plantilla-sm"
                            (click)="editarServicioEnPestana(srv, 'PERSONAL')">
                            ➕ Incorporar Personal / Coordinadores
                          </button>
                          @if (obtenerEmpleadosDelServicio(srv.id).length > 0) {
                            <button
                              type="button"
                              class="btn-outline btn-plantilla-sm"
                              (click)="alternarSeleccionTodosServicio(srv.id)">
                              {{ todosSeleccionadosEnServicio(srv.id) ? '☐ Desmarcar todos' : '☑️ Seleccionar todos' }}
                            </button>
                          }
                        </div>
                      </div>

                      <div class="batch-transfer-bar">
                        <strong>👑 Coordinadores del Servicio (TurnosCuadranteEditar):</strong>
                        @for (coord of obtenerCoordinadoresDelServicio(srv); track coord.id) {
                          <span class="tag-hermano">
                            👑 {{ coord.nombre }}
                            <button
                              type="button"
                              class="btn-tag-remove"
                              [attr.aria-label]="'Quitar coordinador ' + coord.nombre"
                              (click)="alternarCoordinadorServicio.emit({ servicioId: srv.id, empleadoId: coord.id })"
                              title="Quitar como coordinador de este servicio">✕</button>
                          </span>
                        } @empty {
                          <span class="text-muted">Por Servicio Base (puedes asignar coordinadores multi-servicio):</span>
                        }
                        <select
                          class="batch-transfer-select"
                          [attr.aria-label]="'Asignar coordinador a ' + srv.nombre"
                          [ngModel]="''"
                          (ngModelChange)="$event && alternarCoordinadorServicio.emit({ servicioId: srv.id, empleadoId: $event })">
                          <option value="">+ Asignar coordinador (de cualquier servicio)...</option>
                          @for (empCoord of empleados; track empCoord.id) {
                            @if (!esCoordinadorDeServicio(srv, empCoord.id)) {
                              <option [value]="empCoord.id">{{ empCoord.nombre }} ({{ empCoord.categoria }})</option>
                            }
                          }
                        </select>
                      </div>

                      @let selIds = obtenerSeleccionadosEnServicio(srv.id);
                      @if (selIds.length > 0) {
                        <div class="batch-transfer-bar">
                          <strong>🔄 {{ selIds.length }} seleccionado(s) para traslado masivo a:</strong>
                          <select
                            class="batch-transfer-select"
                            [attr.aria-label]="'Servicio destino para traslado desde ' + srv.nombre"
                            [ngModel]="destinoTrasladoPorServicio[srv.id] || ''"
                            (ngModelChange)="destinoTrasladoPorServicio[srv.id] = $event"
                          >
                            <option value="" disabled>-- Elegir servicio destino --</option>
                            @for (dest of servicios; track dest.id) {
                              @if (dest.id !== srv.id) {
                                <option [value]="dest.id">{{ dest.nombre }} ({{ dest.codigo }})</option>
                              }
                            }
                          </select>
                          <button
                            type="button"
                            class="btn-sm-primary"
                            [disabled]="!destinoTrasladoPorServicio[srv.id]"
                            (click)="ejecutarTrasladoLote(srv.id)">
                            🚚 Trasladar Lote
                          </button>
                          <button
                            type="button"
                            class="btn-outline btn-plantilla-sm"
                            (click)="limpiarSeleccionServicio(srv.id)">
                            Cancelar
                          </button>
                        </div>
                      }

                      @if (obtenerEmpleadosDelServicio(srv.id).length === 0) {
                        <div class="personal-drawer-empty">
                          ⚠️ Este servicio no cuenta con personal adscrito actualmente.
                        </div>
                      } @else {
                        <div class="personal-cargos-list">
                          @for (grupo of obtenerEmpleadosAgrupadosPorCargo(srv.id); track grupo.cargo) {
                            <div class="personal-cargo-group">
                              <div class="personal-cargo-header">
                                <strong class="personal-cargo-title">
                                  <span class="personal-cargo-pin" aria-hidden="true">🏷️</span> {{ grupo.cargo }}
                                </strong>
                                <span class="personal-cargo-count">
                                  {{ grupo.colaboradores.length }} {{ grupo.colaboradores.length === 1 ? 'colaborador' : 'colaboradores' }}
                                </span>
                              </div>

                              <div class="personal-cards-grid">
                                @for (colab of grupo.colaboradores; track colab.id) {
                                  @let regSem = colab.horasSemanalesAplicadas ?? colab.empresaContratante?.horasSemanalesContrato ?? colab.horasSemanalesLey ?? 42;
                                  <div
                                    class="colaborador-mini-card"
                                    [class.is-selected]="seleccionadosTraslado.has(colab.id)">
                                    <div class="colaborador-card-top">
                                      <label class="colab-select-label">
                                        <input
                                          type="checkbox"
                                          [checked]="seleccionadosTraslado.has(colab.id)"
                                          (change)="alternarSeleccionColaborador(colab.id)"
                                        />
                                        <div class="colaborador-mini-info">
                                          <span class="colaborador-mini-name" [title]="colab.nombre">
                                            {{ colab.nombre }}
                                          </span>
                                          <span class="colaborador-mini-doc">
                                            CC: {{ colab.documento }}
                                          </span>
                                        </div>
                                      </label>
                                      <div class="colaborador-mini-metrics">
                                        <span
                                          class="colaborador-empresa-badge"
                                          [class.is-pendiente]="colab.empresaContratante?.estadoConfiguracion === 'PENDIENTE_REGLAS'"
                                          [title]="(colab.empresaContratante?.nombre || 'Empresa por defecto') + ' (' + regSem + 'h/sem)'">
                                          {{ colab.empresaContratante?.codigo || 'CST' }} · {{ regSem }}h
                                        </span>
                                        <span class="colaborador-contrato-badge" title="Meta nominal de días hábiles del mes">
                                          ⏱️ {{ colab.horasContratoMes }}h/mes
                                        </span>
                                        <span
                                          class="colaborador-banco-badge"
                                          [class.banco-neg]="(colab.saldoBancoAnterior || 0) < 0"
                                          [class.banco-pos]="(colab.saldoBancoAnterior || 0) > 0"
                                          title="Saldo en Banco de Horas"
                                        >
                                          🏦 {{ (colab.saldoBancoAnterior || 0) > 0 ? '+' : '' }}{{ colab.saldoBancoAnterior || 0 }}h
                                        </span>
                                      </div>
                                    </div>
                                    <div class="colaborador-adscripcion-row">
                                      <span class="adscripcion-label">Servicio:</span>
                                      <select
                                        class="adscripcion-select"
                                        [attr.aria-label]="'Cambiar servicio de ' + colab.nombre"
                                        [ngModel]="colab.servicioBaseId"
                                        (ngModelChange)="cambiarServicioEmpleadoIndividual(colab.id, $event)"
                                      >
                                        @for (sDest of servicios; track sDest.id) {
                                          <option [value]="sDest.id">{{ sDest.codigo }} — {{ sDest.nombre }}</option>
                                        }
                                      </select>
                                      <button
                                        type="button"
                                        class="btn-outline btn-plantilla-sm"
                                        [class.btn-sm-primary]="esCoordinadorDeServicio(srv, colab.id)"
                                        (click)="alternarCoordinadorServicio.emit({ servicioId: srv.id, empleadoId: colab.id })"
                                        [title]="esCoordinadorDeServicio(srv, colab.id) ? 'Quitar como Coordinador de ' + srv.nombre : 'Designar como Coordinador de ' + srv.nombre + ' (TurnosCuadranteEditar)'">
                                        {{ esCoordinadorDeServicio(srv, colab.id) ? '👑 Coord.' : '+ Coord.' }}
                                      </button>
                                    </div>
                                  </div>
                                }
                              </div>
                            </div>
                          }
                        </div>
                      }
                    </div>
                  </td>
                </tr>
              }
            }
          </tbody>
        </table>
      </div>
    </div>

    <!-- ========================================================================= -->
    <!-- MODAL EMERGENTE FLOTANTE: CREAR / EDITAR SERVICIO (3 PESTAÑAS)            -->
    <!-- ========================================================================= -->
    @if (modalAbierto()) {
      <div
        class="srv-modal-backdrop"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="servicioEditandoId ? 'Editar Servicio ' + nuevoServicioNombre : 'Crear Nuevo Servicio'"
        (click)="cerrarModalPorBackdrop($event)">
        <div class="srv-modal-window" id="panel-edicion-servicio" (click)="$event.stopPropagation()">
          <!-- Encabezado Limpio: Título Completo + Botón Cerrar -->
          <div class="srv-modal-header">
            <div class="srv-modal-title-group">
              <span class="srv-modal-icon" aria-hidden="true">{{ servicioEditandoId ? '✏️' : '➕' }}</span>
              <h3>
                @if (servicioEditandoId) {
                  Editando Servicio: {{ nuevoServicioNombre || 'Sin nombre' }}@if (nuevoServicioCodigo && nuevoServicioNombre) { ({{ nuevoServicioCodigo }}) }
                } @else {
                  Crear Nuevo Servicio Hospitalario
                }
              </h3>
            </div>
            <div class="srv-modal-header-right">
              <button
                type="button"
                class="srv-modal-close-btn"
                aria-label="Cerrar modal de servicio"
                (click)="cerrarModalServicio()"
                title="Cerrar">
                ✕
              </button>
            </div>
          </div>

          <!-- Barra de 3 Pestañas Amplias e Interactivas al 100% del Ancho -->
          <div class="srv-modal-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class="srv-modal-tab"
              [class.is-active]="pestanaActiva() === 'GENERAL'"
              [attr.aria-selected]="pestanaActiva() === 'GENERAL'"
              (click)="pestanaActiva.set('GENERAL')">
              <span>⚙️ 1. General, Turnos y Metas</span>
            </button>
            <button
              type="button"
              role="tab"
              class="srv-modal-tab"
              [class.is-active]="pestanaActiva() === 'PERSONAL'"
              [attr.aria-selected]="pestanaActiva() === 'PERSONAL'"
              (click)="pestanaActiva.set('PERSONAL')">
              <span>👥 2. Personal y Coordinadores</span>
            </button>
            <button
              type="button"
              role="tab"
              class="srv-modal-tab"
              [class.is-active]="pestanaActiva() === 'APOYO'"
              [attr.aria-selected]="pestanaActiva() === 'APOYO'"
              (click)="pestanaActiva.set('APOYO')">
              <span>🔗 3. Servicios de Apoyo y Cargos</span>
            </button>
          </div>

          <!-- Cuerpo del Modal -->
          <div class="srv-modal-body">
            <!-- =============================================================== -->
            <!-- PESTAÑA 1: GENERAL, TURNOS OPERATIVOS Y META ÚNICA POR TURNO    -->
            <!-- =============================================================== -->
            @if (pestanaActiva() === 'GENERAL') {
              <div class="srv-form-grid-2col">
                <div class="form-row srv-col-codigo">
                  <label for="input-codigo-servicio">Código (3-6 letras):</label>
                  <input
                    id="input-codigo-servicio"
                    type="text"
                    placeholder="Ej: HEM, UCIP, NEO"
                    [ngModel]="nuevoServicioCodigo"
                    (ngModelChange)="cambiarNuevoServicioCodigo.emit($event)"
                    maxlength="8"
                  />
                </div>
                <div class="form-row srv-col-nombre">
                  <label for="input-nombre-servicio">Nombre del Servicio:</label>
                  <input
                    id="input-nombre-servicio"
                    type="text"
                    placeholder="Ej: Hemodiálisis Ambulatoria"
                    [ngModel]="nuevoServicioNombre"
                    (ngModelChange)="cambiarNuevoServicioNombre.emit($event)"
                  />
                </div>
              </div>

              <div class="srv-form-grid-2col">
                <div class="form-row">
                  <label for="select-macroproceso-servicio">Macroproceso (Mapa de Procesos):</label>
                  <select
                    id="select-macroproceso-servicio"
                    [ngModel]="nuevoServicioTipoAsistencia"
                    (ngModelChange)="onSeleccionarMacroprocesoForm($event)"
                  >
                    @for (m of catalogoMacroprocesos; track m.codigo) {
                      <option [value]="m.codigo">{{ m.icono }} {{ m.nombre }}</option>
                    }
                  </select>
                </div>
                <div class="form-row">
                  <label for="select-modalidad-dias-servicio">Modalidad de Días Operativos:</label>
                  <select
                    id="select-modalidad-dias-servicio"
                    [ngModel]="nuevoServicioModalidadDias"
                    (ngModelChange)="cambiarNuevoServicioModalidadDias.emit($event)"
                  >
                    <option value="TODOS_24_7">🕒 Todos los días 24/7 — Misma meta de Lunes a Domingo y Festivos</option>
                    <option value="TODOS_GUARDIA_FDS">🏥 24/7 Diferenciado — Lun a Sáb base / Dom y Festivos diferenciado</option>
                    <option value="LUN_SAB_SIN_FESTIVOS">📅 Lunes a Sábado — Cierra Domingos y Festivos (Meta 0)</option>
                    <option value="LUN_VIE_HABILES">🏢 Lunes a Viernes Hábiles — Cierra Sábados, Domingos y Festivos</option>
                  </select>
                </div>
              </div>

              @if (nuevoServicioModalidadDias === 'LUN_SAB_SIN_FESTIVOS') {
                <div class="modalidad-info-banner">
                  ✅ De Lunes a Sábado aplica la meta por turno; en Domingos y Festivos el servicio cierra (meta <strong>0</strong>) y el Autocompletado asignará <strong>Libre (L)</strong>.
                </div>
              }
              @if (nuevoServicioModalidadDias === 'LUN_VIE_HABILES') {
                <div class="modalidad-info-banner">
                  ✅ En Sábados, Domingos y Festivos el servicio cierra (meta <strong>0</strong>) y el Autocompletado asignará automáticamente <strong>Libre (L)</strong>.
                </div>
              }

              <!-- Selector Limpio de Turnos Operativos -->
              <div class="form-row">
                <div class="turnos-servicio-header">
                  <div>
                    <label class="turnos-servicio-title">Turnos Operativos Habilitados en el Servicio:</label>
                    <small class="turnos-servicio-subhint">
                      ℹ️ Descansos (<code>L</code>, <code>S</code>, <code>COMP</code>) y novedades de ley (<code>VAC</code>, <code>INC</code>, <code>LIC</code>, <code>FAM</code>) se incluyen automáticamente.
                    </small>
                  </div>
                  <div class="turnos-plantillas-row">
                    <button type="button" class="btn-outline btn-plantilla-sm" (click)="aplicarPlantillaTurnosServicio.emit('ROTATIVO_8H')">
                      Rotativo 8h
                    </button>
                    <button type="button" class="btn-outline btn-plantilla-sm" (click)="aplicarPlantillaTurnosServicio.emit('GUARDIAS_12_24')">
                      Guardias 12h/24h
                    </button>
                    <button type="button" class="btn-outline btn-plantilla-sm" (click)="aplicarPlantillaTurnosServicio.emit('ADMINISTRATIVO')">
                      Administrativo
                    </button>
                    <button type="button" class="btn-outline btn-plantilla-sm" (click)="aplicarPlantillaTurnosServicio.emit('TODOS')">
                      Todos
                    </button>
                  </div>
                </div>
                <div class="turnos-chips-container">
                  @for (t of turnosOperativosDisponiblesEnForm; track t.codigo) {
                    @let activo = esTurnoHabilitadoEnServicioForm(t.codigo);
                    <button
                      type="button"
                      class="turno-chip-toggle"
                      [class.is-inactive]="!activo"
                      [attr.aria-pressed]="activo"
                      (click)="alternarTurnoEnServicioForm.emit(t.codigo)"
                      [title]="t.nombre + ' (' + t.horario + ')'"
                      [style.background-color]="activo ? t.bgHex : '#ffffff'"
                      [style.color]="activo ? t.textHex : '#94a3b8'"
                      [style.border-color]="activo ? t.borderHex : '#cbd5e1'">
                      <span>{{ activo ? '✓' : '+' }}</span>
                      <span>{{ t.codigo }}</span>
                      <span class="turno-chip-nombre">{{ t.nombre }}</span>
                    </button>
                  }
                </div>
              </div>

              <!-- Matriz Simplificada de Meta Única por Turno Operativo -->
              @if (nuevoServicioMetasPorTurno.length > 0) {
                @let balanceCap = resumenCapacidadServicioForm;
                <div class="form-row metas-turno-box">
                  <div class="cargos-desglose-header">
                    <label class="metas-turno-title">
                      🎯 Meta Diaria de Personal por Turno Operativo:
                    </label>
                    <small class="metas-turno-hint">
                      🟢 Cumple meta (≥ Meta) · 🔴 Déficit (&lt; Meta)
                    </small>
                  </div>
                  <div class="table-responsive">
                    <table class="metas-turno-table">
                      <thead>
                        <tr>
                          <th>Turno Operativo</th>
                          <th>Horario / Duración</th>
                          <th>
                            {{
                              nuevoServicioModalidadDias === 'TODOS_24_7'
                                ? 'Meta Diaria (Lun–Dom y Festivos)'
                                : nuevoServicioModalidadDias === 'LUN_VIE_HABILES'
                                  ? 'Meta Diaria (Lunes a Viernes)'
                                  : 'Meta Diaria (Lunes a Sábado)'
                            }}
                          </th>
                          @if (nuevoServicioModalidadDias === 'TODOS_GUARDIA_FDS') {
                            <th class="col-df">Meta Domingos y Festivos</th>
                          }
                        </tr>
                      </thead>
                      <tbody>
                        @for (m of nuevoServicioMetasPorTurno; track m.codigoTurno) {
                          <tr>
                            <td>
                              <div class="meta-turno-badge-cell">
                                <span
                                  class="mini-shift"
                                  [style.background-color]="m.colorHex || '#E0F2FE'"
                                  [style.color]="obtenerCfgMeta(m.codigoTurno)?.textHex || '#0F172A'"
                                  [style.border-color]="obtenerCfgMeta(m.codigoTurno)?.borderHex || '#94A3B8'">
                                  {{ m.codigoTurno }}
                                </span>
                                <strong>{{ m.nombreTurno || m.codigoTurno }}</strong>
                              </div>
                            </td>
                            <td class="text-muted font-mono">
                              {{ m.horasOrdinarias || 8 }}h · {{ m.horaInicio }}-{{ m.horaFin }}
                            </td>
                            <td class="meta-input-cell">
                              <input
                                type="number"
                                min="0"
                                max="50"
                                class="cargo-meta-input"
                                [attr.aria-label]="'Meta diaria ' + m.codigoTurno"
                                [ngModel]="m.esperadoBase"
                                (ngModelChange)="actualizarMetaTurnoEnServicioForm.emit({ codigoTurno: m.codigoTurno, campo: 'esperadoBase', valor: +$event })"
                              />
                            </td>
                            @if (nuevoServicioModalidadDias === 'TODOS_GUARDIA_FDS') {
                              <td class="meta-input-cell">
                                <input
                                  type="number"
                                  min="0"
                                  max="50"
                                  class="cargo-meta-input"
                                  [attr.aria-label]="'Meta dom/fest ' + m.codigoTurno"
                                  [ngModel]="m.esperadoDomFest"
                                  (ngModelChange)="actualizarMetaTurnoEnServicioForm.emit({ codigoTurno: m.codigoTurno, campo: 'esperadoDomFest', valor: +$event })"
                                />
                              </td>
                            }
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>

                  <!-- Pre-check Capacidad vs Demanda Mensual -->
                  <div
                    class="capacidad-demanda-banner"
                    [class.cap-deficit]="(servicioEditandoId || balanceCap.personas > 0) && balanceCap.diferencia < 0"
                    [class.cap-ok]="(servicioEditandoId || balanceCap.personas > 0) && balanceCap.diferencia >= 0">
                    <div class="cap-row">
                      <span>📊 Demanda mensual ({{ balanceCap.mesNombre }}): <strong>{{ balanceCap.demandaHoras }}h/mes</strong></span>
                      @if (servicioEditandoId || balanceCap.personas > 0) {
                        <span>
                          👥 Plantilla ({{ balanceCap.personas }} colab.@if (balanceCap.personasIncorporadas > 0) { , +{{ balanceCap.personasIncorporadas }} a adscribir }):
                          <strong>{{ balanceCap.capacidadHoras }}h/mes</strong>
                          ({{ balanceCap.diferencia >= 0 ? '+' : '' }}{{ balanceCap.diferencia }}h)
                        </span>
                      } @else {
                        <span>👥 Personal estimado requerido (~168h/mes): <strong>{{ balanceCap.personasEstimadas }} colab.</strong></span>
                      }
                    </div>
                    @if ((servicioEditandoId || balanceCap.personas > 0) && balanceCap.diferencia < 0) {
                      <small class="cap-alert-text">
                        ⚠️ La demanda mensual supera la capacidad nominal proyectada en {{ -balanceCap.diferencia }}h (puedes adscribir más personal en la pestaña "2. Personal y Coordinadores").
                      </small>
                    }
                  </div>
                </div>
              } @else {
                <div class="modalidad-info-banner">
                  💡 Selecciona al menos un turno operativo arriba para configurar su meta diaria de cobertura.
                </div>
              }
            }

            <!-- =============================================================== -->
            <!-- PESTAÑA 2: PERSONAL Y COORDINADORES DEL SERVICIO                -->
            <!-- =============================================================== -->
            @if (pestanaActiva() === 'PERSONAL') {
              @if (servicioActualEditando; as srvEd) {
                <div class="form-row empleados-adscribir-box">
                  <div class="empleados-adscribir-header">
                    <label class="empleados-adscribir-title">
                      👑 Coordinadores del Servicio:
                    </label>
                    <span class="empleados-adscribir-counter has-selection">
                      {{ obtenerCoordinadoresDelServicio(srvEd).length }} asignado(s)
                    </span>
                  </div>
                  <small class="empleados-adscribir-note">
                    Los coordinadores aquí asignados pueden planificar este cuadrante, rotar personal y aprobar solicitudes de este servicio aunque su servicio base sea otro.
                  </small>
                  <div class="batch-transfer-bar modal-coord-bar">
                    @for (coord of obtenerCoordinadoresDelServicio(srvEd); track coord.id) {
                      <span class="tag-hermano">
                        👑 {{ coord.nombre }} ({{ coord.categoria }})
                        <button
                          type="button"
                          class="btn-tag-remove"
                          [attr.aria-label]="'Quitar coordinador ' + coord.nombre"
                          (click)="alternarCoordinadorServicio.emit({ servicioId: srvEd.id, empleadoId: coord.id })"
                          title="Quitar como coordinador de este servicio">✕</button>
                      </span>
                    } @empty {
                      <span class="text-muted">Sin coordinadores adicionales específicos (coordina por Servicio Base).</span>
                    }
                    <select
                      class="batch-transfer-select"
                      [attr.aria-label]="'Asignar coordinador a ' + srvEd.nombre"
                      [ngModel]="''"
                      (ngModelChange)="$event && alternarCoordinadorServicio.emit({ servicioId: srvEd.id, empleadoId: $event })">
                      <option value="">+ Asignar coordinador (de cualquier servicio)...</option>
                      @for (empCoord of empleados; track empCoord.id) {
                        @if (!esCoordinadorDeServicio(srvEd, empCoord.id)) {
                          <option [value]="empCoord.id">{{ empCoord.nombre }} — {{ empCoord.categoria }}</option>
                        }
                      }
                    </select>
                  </div>
                </div>
              } @else {
                <div class="modalidad-info-banner">
                  👑 Una vez creado el servicio podrás designar coordinadores multi-servicio adicionales.
                </div>
              }

              <!-- Incorporación / Adscripción de Colaboradores al Guardar -->
              <div class="form-row empleados-adscribir-box">
                <div class="empleados-adscribir-header">
                  <label class="empleados-adscribir-title">
                    @if (servicioEditandoId) {
                      👥 Incorporar Colaboradores Adicionales ({{ obtenerEmpleadosDelServicio(servicioEditandoId).length }} ya en este servicio):
                    } @else {
                      👥 Personal Inicial a Adscribir a este Servicio (Opcional):
                    }
                  </label>
                  <span class="empleados-adscribir-counter" [class.has-selection]="nuevoServicioEmpleadosIds.length > 0">
                    {{ nuevoServicioEmpleadosIds.length }} seleccionado(s) para incorporar
                  </span>
                </div>
                <small class="empleados-adscribir-note">
                  ℹ️ Marca colaboradores de otros servicios para trasladarlos a este servicio al guardar.
                </small>

                <div class="empleados-adscribir-toolbar">
                  <input
                    type="search"
                    class="empleados-adscribir-search"
                    aria-label="Buscar colaborador para adscribir al servicio"
                    placeholder="🔍 Buscar por nombre, cédula o cargo..."
                    [ngModel]="busquedaEmpleadoForm()"
                    (ngModelChange)="busquedaEmpleadoForm.set($event)"
                  />
                  <select
                    class="empleados-adscribir-origin-select"
                    aria-label="Filtrar colaboradores por servicio actual"
                    [ngModel]="filtroOrigenEmpleadoForm()"
                    (ngModelChange)="filtroOrigenEmpleadoForm.set($event)"
                  >
                    <option value="TODOS">Todos los servicios origen</option>
                    @for (srvOrig of servicios; track srvOrig.id) {
                      @if (srvOrig.id !== servicioEditandoId) {
                        <option [value]="srvOrig.id">{{ srvOrig.codigo }} — {{ srvOrig.nombre }}</option>
                      }
                    }
                  </select>
                  @if (nuevoServicioCargosPermitidosIds.length > 0) {
                    <label class="empleados-adscribir-check-compat">
                      <input
                        type="checkbox"
                        [ngModel]="soloCargosPermitidosForm()"
                        (ngModelChange)="soloCargosPermitidosForm.set($event)"
                      />
                      <span>Solo cargos permitidos</span>
                    </label>
                  }
                  <div class="empleados-adscribir-actions">
                    <button
                      type="button"
                      class="btn-outline btn-xs"
                      [disabled]="empleadosCandidatosParaForm.length === 0"
                      (click)="seleccionarVisiblesEnForm()"
                    >
                      ✓ Visibles ({{ empleadosCandidatosParaForm.length }})
                    </button>
                    <button
                      type="button"
                      class="btn-outline btn-xs"
                      [disabled]="nuevoServicioEmpleadosIds.length === 0"
                      (click)="limpiarEmpleadosSeleccionadosForm()"
                    >
                      Limpiar ({{ nuevoServicioEmpleadosIds.length }})
                    </button>
                  </div>
                </div>

                <div class="empleados-adscribir-list">
                  @for (emp of empleadosCandidatosParaForm; track emp.id) {
                    @let empSel = esEmpleadoSeleccionadoEnForm(emp.id);
                    @let empCompat = esCargoCompatibleConForm(emp);
                    <label
                      class="empleado-adscribir-item"
                      [class.is-selected]="empSel"
                      [class.is-incompatible]="!empCompat"
                    >
                      <div class="empleado-adscribir-left">
                        <input
                          type="checkbox"
                          [checked]="empSel"
                          (change)="alternarEmpleadoEnServicioForm.emit(emp.id)"
                        />
                        <div class="empleado-adscribir-ident">
                          <span class="empleado-adscribir-nombre">{{ emp.nombre }}</span>
                          <span class="empleado-adscribir-sub">
                            CC: {{ emp.documento }} · <strong>{{ emp.categoria }}</strong>
                          </span>
                        </div>
                      </div>
                      <div class="empleado-adscribir-badges">
                        <span class="badge-origen-srv" title="Servicio base actual del colaborador">
                          Actual: {{ obtenerNombreServicio(emp.servicioBaseId) }}
                        </span>
                        <span class="badge-horas-emp">{{ emp.horasContratoMes }}h/mes</span>
                        @if (!empCompat) {
                          <span
                            class="badge-cargo-warn"
                            title="Este cargo no está marcado entre los cargos permitidos del servicio"
                          >
                            ⚠️ Cargo distinto
                          </span>
                        }
                      </div>
                    </label>
                  } @empty {
                    <div class="empleados-adscribir-empty">
                      No hay colaboradores disponibles con los filtros actuales.
                    </div>
                  }
                </div>
              </div>
            }

            <!-- =============================================================== -->
            <!-- PESTAÑA 3: SERVICIOS DE APOYO Y CARGOS PROFESIONALES PERMITIDOS -->
            <!-- =============================================================== -->
            @if (pestanaActiva() === 'APOYO') {
              <!-- Vinculación de Servicios de Apoyo (Hermanos) -->
              <div class="form-row cargos-permitidos-box">
                <div class="cargos-permitidos-header">
                  <label class="cargos-permitidos-title">
                    🔗 Servicios de Apoyo Vinculados (Rotación Inter-Servicios):
                  </label>
                  <small class="cargos-permitidos-hint">
                    Permite rotar colaboradores de apoyo entre servicios compatibles
                  </small>
                </div>

                @if (servicioActualEditando; as srvEd) {
                  <div class="hermanos-tags-wrap modal-hermanos-current">
                    @if (srvEd.hermanos && srvEd.hermanos.length > 0) {
                      @for (h of srvEd.hermanos; track h.id) {
                        <span class="tag-hermano">
                          🔗 {{ h.nombre }} ({{ h.codigo }})
                          <button
                            type="button"
                            class="btn-tag-remove"
                            [attr.aria-label]="'Quitar vínculo de apoyo ' + h.nombre"
                            (click)="desenlazarServicioHermano.emit({ srvId: srvEd.id, hermanoId: h.id })"
                            title="Quitar vínculo de apoyo"
                          >✕</button>
                        </span>
                      }
                    } @else {
                      <span class="text-muted">Este servicio aún no tiene servicios de apoyo vinculados.</span>
                    }
                  </div>

                  <div class="modal-apoyo-link-row">
                    <select
                      id="select-enlace-srv2"
                      class="modal-apoyo-select"
                      [ngModel]="enlaceHermanoSrv2"
                      (ngModelChange)="cambiarEnlaceHermanoSrv2.emit($event)"
                    >
                      <option value="">-- Seleccionar Servicio de Apoyo para vincular --</option>
                      @for (s of servicios; track s.id) {
                        @if (s.id !== srvEd.id && !yaEsHermano(srvEd, s.id)) {
                          @let comp = estadoCompatibilidadCargos(srvEd.id, s);
                          <option [value]="s.id">
                            {{ s.nombre }} ({{ s.codigo }})
                            @if (comp === 'COMPATIBLE') { — ✅ Cargo compatible }
                            @else if (comp === 'INCOMPATIBLE') { — ⚠️ Cargos distintos }
                          </option>
                        }
                      }
                    </select>
                    <button
                      type="button"
                      class="btn-wizard"
                      [disabled]="!enlaceHermanoSrv2"
                      (click)="vincularHermanoDesdeModal()">
                      🔗 Vincular Apoyo
                    </button>
                  </div>
                } @else {
                  <div class="modalidad-info-banner">
                    ℹ️ Guarda primero el nuevo servicio para habilitar la vinculación bidireccional con servicios de apoyo.
                  </div>
                }
              </div>

              <!-- Cargos Profesionales Permitidos & Regla de Permutas Multi-Cargo -->
              <div class="form-row cargos-permitidos-box">
                <div class="cargos-permitidos-header">
                  <label class="cargos-permitidos-title">
                    🎓 Cargos Profesionales Permitidos en este Servicio:
                  </label>
                  <small class="cargos-permitidos-hint">
                    @if (nuevoServicioCargosPermitidosIds.length === 0) {
                      Sin restricción específica (admite todos los cargos)
                    } @else {
                      {{ nuevoServicioCargosPermitidosIds.length }} cargo(s) habilitado(s)
                    }
                  </small>
                </div>
                <div class="cargos-permitidos-chips">
                  @for (cat of categoriasProfesionales; track cat.id) {
                    @let cargoSel = esCargoPermitidoEnServicioForm(cat.id);
                    <button
                      type="button"
                      class="cargo-permitido-chip"
                      [class.is-active]="cargoSel"
                      [attr.aria-pressed]="cargoSel"
                      (click)="alternarCargoPermitidoEnServicioForm.emit(cat.id)">
                      <span>{{ cargoSel ? '✓' : '+' }}</span>
                      <span>{{ cat.nombre }}</span>
                    </button>
                  } @empty {
                    <span class="text-muted">Cargando catálogo de cargos profesionales...</span>
                  }
                </div>
                <label class="check-row-servicio">
                  <input
                    type="checkbox"
                    [ngModel]="nuevoServicioPermitePermutaEntreCargos"
                    (ngModelChange)="cambiarNuevoServicioPermitePermutaEntreCargos.emit($event)"
                  />
                  <span>
                    🔄 Permitir permutas entre distintos cargos permitidos de este servicio (ej. Auxiliares / Técnicos / Tecnólogos con funciones equivalentes)
                  </span>
                </label>
              </div>
            }
          </div>

          <!-- Pie del Modal -->
          <div class="srv-modal-footer">
            <div class="srv-modal-footer-left">
              <small class="text-muted">
                @if (servicioEditandoId) {
                  Editando ID: <code>{{ nuevoServicioCodigo }}</code>
                } @else {
                  Nuevo servicio hospitalario
                }
              </small>
            </div>
            <div class="srv-modal-footer-actions">
              <button type="button" class="btn-outline" (click)="cerrarModalServicio()">
                ✕ Cancelar
              </button>
              <button type="button" class="btn-primary" (click)="guardarYCerrarModal()">
                💾 {{ servicioEditandoId ? 'Guardar Cambios' : 'Crear Servicio' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    }
  `,
})
export class ConfiguracionServiciosComponent implements OnChanges {
  @Input() macroprocesos: MacroprocesoInfo[] = [];
  @Input() servicios: ServicioHospitalario[] = [];
  @Input() empleados: EmpleadoHospital[] = [];
  @Input() categoriasProfesionales: CategoriaProfesionalItem[] = [];
  @Input() totalCategoriasUnicas = 0;
  @Input() totalEnlacesApoyo = 0;
  @Input() servicioEditandoId: string | null = null;
  @Input() nuevoServicioCodigo = '';
  @Input() nuevoServicioNombre = '';
  @Input() nuevoServicioTipoAsistencia: TipoAsistencia | any = 'URGENCIAS';
  @Input() nuevoServicioModalidadDias: ModalidadDiasServicio | any = 'TODOS_24_7';
  @Input() nuevoServicioPermitePermutaEntreCargos = false;
  @Input() nuevoServicioCargosPermitidosIds: string[] = [];
  @Input() nuevoServicioEmpleadosIds: string[] = [];
  @Input() nuevoServicioMetasPorTurno: MetaTurnoServicio[] = [];
  @Input() nuevoServicioReqDia = 4;
  @Input() nuevoServicioReqNoche = 2;
  @Input() nuevoServicioReqDiaDomFest = 2;
  @Input() nuevoServicioReqNocheDomFest = 1;
  @Input() listaTurnosCatalogo: TipoTurnoConfig[] = [];
  @Input() nuevoServicioTurnosHabilitados: string[] = [];
  @Input() nuevoServicioReglasPorCargo: ReglaCargoServicio[] = [];
  @Input() turnosOperativosHabilitadosEnForm: TipoTurnoConfig[] = [];
  @Input() enlaceHermanoSrv1 = '';
  @Input() enlaceHermanoSrv2 = '';
  @Input() catalogoTurnosMap: Record<string, TipoTurnoConfig> = {};

  @Output() cambiarNuevoServicioCodigo = new EventEmitter<string>();
  @Output() cambiarNuevoServicioNombre = new EventEmitter<string>();
  @Output() cambiarNuevoServicioTipoAsistencia = new EventEmitter<any>();
  @Output() cambiarNuevoServicioModalidadDias = new EventEmitter<any>();
  @Output() cambiarNuevoServicioPermitePermutaEntreCargos = new EventEmitter<boolean>();
  @Output() alternarCargoPermitidoEnServicioForm = new EventEmitter<string>();
  @Output() alternarEmpleadoEnServicioForm = new EventEmitter<string>();
  @Output() cambiarNuevoServicioEmpleadosIds = new EventEmitter<string[]>();
  @Output() actualizarMetaTurnoEnServicioForm = new EventEmitter<{
    codigoTurno: string;
    campo: 'minimoBase' | 'esperadoBase' | 'minimoDomFest' | 'esperadoDomFest';
    valor: number;
  }>();
  @Output() cambiarNuevoServicioReqDia = new EventEmitter<number>();
  @Output() cambiarNuevoServicioReqNoche = new EventEmitter<number>();
  @Output() cambiarNuevoServicioReqDiaDomFest = new EventEmitter<number>();
  @Output() cambiarNuevoServicioReqNocheDomFest = new EventEmitter<number>();
  @Output() aplicarPlantillaTurnosServicio = new EventEmitter<'ROTATIVO_8H' | 'GUARDIAS_12_24' | 'ADMINISTRATIVO' | 'TODOS'>();
  @Output() alternarTurnoEnServicioForm = new EventEmitter<string>();
  @Output() actualizarMetaCargoForm = new EventEmitter<{ categoriaNombre: string; campo: 'reqDia' | 'reqNoche' | 'reqDiaDomFest' | 'reqNocheDomFest'; valor: number }>();
  @Output() alternarTurnoEnCargoForm = new EventEmitter<{ categoriaNombre: string; codigoTurno: string }>();
  @Output() guardarServicioAutonomo = new EventEmitter<void>();
  @Output() cancelarEdicionServicio = new EventEmitter<void>();
  @Output() cambiarEnlaceHermanoSrv1 = new EventEmitter<string>();
  @Output() cambiarEnlaceHermanoSrv2 = new EventEmitter<string>();
  @Output() guardarEnlaceHermanos = new EventEmitter<void>();
  @Output() desenlazarServicioHermano = new EventEmitter<{ srvId: string; hermanoId: string }>();
  @Output() abrirCuadroServicio = new EventEmitter<string>();
  @Output() cargarServicioParaEdicion = new EventEmitter<ServicioHospitalario>();
  @Output() eliminarServicioAutonomo = new EventEmitter<ServicioHospitalario>();
  @Output() adscribirEmpleadoAServicio = new EventEmitter<{ empleadoId: string; servicioBaseId: string }>();
  @Output() adscribirLoteAServicio = new EventEmitter<{ empleadoIds: string[]; servicioBaseId: string }>();
  @Output() alternarCoordinadorServicio = new EventEmitter<{ servicioId: string; empleadoId: string }>();

  modalAbierto = signal<boolean>(false);
  pestanaActiva = signal<PestanaModalServicio>('GENERAL');
  serviciosExpandidos = signal<Set<string>>(new Set<string>());
  serviciosTurnosExpandidos = signal<Set<string>>(new Set<string>());
  filtroMacroproceso = signal<string>('TODOS');
  busquedaServicio = signal<string>('');
  busquedaEmpleadoForm = signal<string>('');
  filtroOrigenEmpleadoForm = signal<string>('TODOS');
  soloCargosPermitidosForm = signal<boolean>(false);
  seleccionadosTraslado = new Set<string>();
  destinoTrasladoPorServicio: Record<string, string> = {};

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['servicioEditandoId']) {
      const curr = changes['servicioEditandoId'].currentValue;
      const prev = changes['servicioEditandoId'].previousValue;
      if (curr && !this.modalAbierto()) {
        this.modalAbierto.set(true);
      } else if (!curr && prev && this.modalAbierto()) {
        // El store finalizó guardado y limpió servicioEditandoId -> cerrar modal
        this.modalAbierto.set(false);
      }
    }
  }

  abrirModalNuevoServicio(): void {
    this.cancelarEdicionServicio.emit();
    this.busquedaEmpleadoForm.set('');
    this.filtroOrigenEmpleadoForm.set('TODOS');
    this.pestanaActiva.set('GENERAL');
    this.modalAbierto.set(true);
    setTimeout(() => {
      if (this.nuevoServicioMetasPorTurno.length === 0) {
        this.aplicarPlantillaTurnosServicio.emit('ROTATIVO_8H');
      }
    }, 0);
  }

  editarServicioEnPestana(srv: ServicioHospitalario, pestana: PestanaModalServicio = 'GENERAL'): void {
    this.busquedaEmpleadoForm.set('');
    this.filtroOrigenEmpleadoForm.set('TODOS');
    this.pestanaActiva.set(pestana);
    this.cargarServicioParaEdicion.emit(srv);
    this.cambiarEnlaceHermanoSrv1.emit(srv.id);
    this.modalAbierto.set(true);
  }

  cerrarModalServicio(): void {
    this.modalAbierto.set(false);
    this.cancelarEdicionServicio.emit();
  }

  cerrarModalPorBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      this.cerrarModalServicio();
    }
  }

  guardarYCerrarModal(): void {
    if (!this.nuevoServicioCodigo.trim() || !this.nuevoServicioNombre.trim()) {
      this.pestanaActiva.set('GENERAL');
      this.guardarServicioAutonomo.emit();
      return;
    }
    const eraCreacion = !this.servicioEditandoId;
    this.guardarServicioAutonomo.emit();
    if (eraCreacion) {
      this.modalAbierto.set(false);
    }
  }

  vincularHermanoDesdeModal(): void {
    if (!this.servicioEditandoId || !this.enlaceHermanoSrv2) return;
    this.cambiarEnlaceHermanoSrv1.emit(this.servicioEditandoId);
    this.guardarEnlaceHermanos.emit();
  }

  yaEsHermano(srv: ServicioHospitalario, candidatoId: string): boolean {
    return (srv.hermanos || []).some((h) => h.id === candidatoId);
  }

  get servicioActualEditando(): ServicioHospitalario | null {
    if (!this.servicioEditandoId) return null;
    return (this.servicios || []).find((s) => s.id === this.servicioEditandoId) || null;
  }

  /**
   * Lista depurada de turnos seleccionables por servicio (incluye turnos operativos,
   * disponibilidad DISP y turnos especiales/descansos personalizados como LE;
   * excluye descansos universales L/S/COMP y novedades de ley VAC/INC/LIC/FAM).
   */
  get turnosOperativosDisponiblesEnForm(): TipoTurnoConfig[] {
    const codigosDescansoUniversal = new Set(['L', 'S', 'COMP', 'VAC', 'INC', 'LIC', 'FAM']);
    return (this.listaTurnosCatalogo || []).filter((t) => {
      const cod = (t.codigo || '').toUpperCase();
      if (codigosDescansoUniversal.has(cod)) return false;
      if (t.esSistemaObligatorio || t.esAusencia) return false;
      return t.activo !== false || this.esTurnoHabilitadoEnServicioForm(cod);
    });
  }

  get resumenCapacidadServicioForm(): {
    demandaHoras: number;
    capacidadHoras: number;
    diferencia: number;
    personas: number;
    personasIncorporadas: number;
    personasEstimadas: number;
    mesNombre: string;
  } {
    const hoyIso = hoyColombiaIso();
    const anio = Number(hoyIso.substring(0, 4)) || new Date().getFullYear();
    const mes = Number(hoyIso.substring(5, 7)) || new Date().getMonth() + 1;
    const totalDias = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
    let diasDomFest = 0;
    let diasNoDomFest = 0;
    let diasLunVieNoFest = 0;

    for (let d = 1; d <= totalDias; d++) {
      const iso = `${anio}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dow = new Date(Date.UTC(anio, mes - 1, d)).getUTCDay();
      const esDomOFest = dow === 0 || Boolean(FestivosColombiaHelper.esFestivo(iso));
      if (esDomOFest) {
        diasDomFest++;
      } else {
        diasNoDomFest++;
        if (dow >= 1 && dow <= 5) {
          diasLunVieNoFest++;
        }
      }
    }

    const mod = this.nuevoServicioModalidadDias;
    let demandaHoras = 0;
    for (const m of this.nuevoServicioMetasPorTurno) {
      const cfg = this.catalogoTurnosMap[m.codigoTurno.toUpperCase()];
      const hTurno = Number(cfg?.horasOrdinarias ?? m.horasOrdinarias ?? 8);
      if (hTurno <= 0) continue;
      const metaBase = Number(m.esperadoBase ?? m.minimoBase ?? 0);
      const metaDom = Number(m.esperadoDomFest ?? m.minimoDomFest ?? 0);
      if (mod === 'LUN_VIE_HABILES') {
        demandaHoras += metaBase * diasLunVieNoFest * hTurno;
      } else if (mod === 'LUN_SAB_SIN_FESTIVOS') {
        demandaHoras += metaBase * diasNoDomFest * hTurno;
      } else if (mod === 'TODOS_GUARDIA_FDS') {
        demandaHoras += (metaBase * diasNoDomFest + metaDom * diasDomFest) * hTurno;
      } else {
        demandaHoras += metaBase * totalDias * hTurno;
      }
    }

    const existentes = this.servicioEditandoId
      ? this.obtenerEmpleadosDelServicio(this.servicioEditandoId)
      : [];
    const selSet = new Set(this.nuevoServicioEmpleadosIds || []);
    const nuevos = (this.empleados || []).filter(
      (e) => selSet.has(e.id) && e.servicioBaseId !== this.servicioEditandoId
    );
    const empsSrv = [...existentes, ...nuevos];

    const capacidadHoras = r2(
      empsSrv.reduce((acc, e) => acc + (Number(e.horasContratoMes) || 0), 0)
    );
    const demandaRed = r2(demandaHoras);
    const diferencia = r2(capacidadHoras - demandaRed);
    const mesesNom = ['', 'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

    return {
      demandaHoras: demandaRed,
      capacidadHoras,
      diferencia,
      personas: empsSrv.length,
      personasIncorporadas: nuevos.length,
      personasEstimadas: Math.max(0, Math.ceil(demandaRed / 168)),
      mesNombre: `${mesesNom[mes] || mes} ${anio}`,
    };
  }

  get empleadosCandidatosParaForm(): EmpleadoHospital[] {
    const terminos = dividirTerminosBusqueda(this.busquedaEmpleadoForm());
    const origenRaw = this.filtroOrigenEmpleadoForm();
    const origen = origenRaw && origenRaw !== this.servicioEditandoId ? origenRaw : 'TODOS';
    const soloCompat = this.soloCargosPermitidosForm() && (this.nuevoServicioCargosPermitidosIds || []).length > 0;

    const filtrados = (this.empleados || []).filter((emp) => {
      if (this.servicioEditandoId && emp.servicioBaseId === this.servicioEditandoId) {
        return false;
      }
      if (origen !== 'TODOS' && emp.servicioBaseId !== origen) {
        return false;
      }
      if (soloCompat && !this.esCargoCompatibleConForm(emp)) {
        return false;
      }
      if (terminos.length > 0) {
        const srvNom = this.obtenerNombreServicio(emp.servicioBaseId);
        if (!coincideBusquedaCampos(terminos, [emp.nombre, emp.documento, emp.categoria, srvNom])) {
          return false;
        }
      }
      return true;
    });

    return filtrados.sort((a, b) => {
      const ca = this.esCargoCompatibleConForm(a) ? 0 : 1;
      const cb = this.esCargoCompatibleConForm(b) ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return a.nombre.localeCompare(b.nombre);
    });
  }

  obtenerNombreServicio(servicioId?: string): string {
    if (!servicioId) return 'Sin asignar';
    const srv = (this.servicios || []).find((s) => s.id === servicioId);
    return srv ? `${srv.codigo} · ${srv.nombre}` : servicioId;
  }

  esEmpleadoSeleccionadoEnForm(empleadoId: string): boolean {
    return (this.nuevoServicioEmpleadosIds || []).includes(empleadoId);
  }

  esCargoCompatibleConForm(emp: EmpleadoHospital): boolean {
    const permitidos = this.nuevoServicioCargosPermitidosIds || [];
    if (permitidos.length === 0) return true;
    if (emp.categoriaId && permitidos.includes(emp.categoriaId)) return true;
    const nombresPermitidos = new Set(
      (this.categoriasProfesionales || [])
        .filter((c) => permitidos.includes(c.id))
        .map((c) => c.nombre.trim().toLowerCase())
    );
    return nombresPermitidos.has((emp.categoria || '').trim().toLowerCase());
  }

  seleccionarVisiblesEnForm(): void {
    const visiblesIds = this.empleadosCandidatosParaForm.map((e) => e.id);
    const combinados = Array.from(new Set([...(this.nuevoServicioEmpleadosIds || []), ...visiblesIds]));
    this.cambiarNuevoServicioEmpleadosIds.emit(combinados);
  }

  limpiarEmpleadosSeleccionadosForm(): void {
    this.cambiarNuevoServicioEmpleadosIds.emit([]);
  }

  get catalogoMacroprocesos(): MacroprocesoInfo[] {
    return this.macroprocesos || [];
  }

  get serviciosFiltrados(): ServicioHospitalario[] {
    const f = this.filtroMacroproceso();
    const terminos = dividirTerminosBusqueda(this.busquedaServicio());
    return (this.servicios || []).filter((s) => {
      if (f && f !== 'TODOS' && (s.tipoAsistencia || 'URGENCIAS').toUpperCase() !== f) {
        return false;
      }
      if (terminos.length > 0) {
        const coordsNombres = this.obtenerCoordinadoresDelServicio(s)
          .map((c) => c.nombre)
          .join(' ');
        if (!coincideBusquedaCampos(terminos, [s.codigo, s.nombre, coordsNombres])) {
          return false;
        }
      }
      return true;
    });
  }

  infoMacroproceso(codigo?: string): { codigo: string; nombre: string; nombreCorto: string; icono: string; modalidadSugerida?: any; plantillaTurnosSugerida?: any } {
    const cod = (codigo || 'URGENCIAS').toUpperCase();
    return (
      (this.macroprocesos || []).find((m) => m.codigo === cod) || {
        codigo: cod,
        nombre: cod,
        nombreCorto: cod,
        icono: '🏥',
      }
    );
  }

  contarServiciosEnMacroproceso(codigo: string): number {
    return (this.servicios || []).filter(
      (s) => (s.tipoAsistencia || 'URGENCIAS').toUpperCase() === codigo
    ).length;
  }

  onSeleccionarMacroprocesoForm(codigo: string): void {
    this.cambiarNuevoServicioTipoAsistencia.emit(codigo);
    if (!this.servicioEditandoId) {
      const info = this.infoMacroproceso(codigo);
      if (info.modalidadSugerida) {
        this.cambiarNuevoServicioModalidadDias.emit(info.modalidadSugerida);
      }
      if (info.plantillaTurnosSugerida) {
        this.aplicarPlantillaTurnosServicio.emit(info.plantillaTurnosSugerida);
      }
    }
  }

  alternarDesplieguePersonal(servicioId: string): void {
    this.serviciosExpandidos.update((set) => {
      const nuevo = new Set(set);
      if (nuevo.has(servicioId)) {
        nuevo.delete(servicioId);
      } else {
        nuevo.add(servicioId);
      }
      return nuevo;
    });
  }

  alternarDespliegueTurnos(servicioId: string): void {
    this.serviciosTurnosExpandidos.update((set) => {
      const nuevo = new Set(set);
      if (nuevo.has(servicioId)) {
        nuevo.delete(servicioId);
      } else {
        nuevo.add(servicioId);
      }
      return nuevo;
    });
  }

  construirTooltipResumenTurnos(
    srv: ServicioHospitalario,
    turnos: Array<{ codigo: string; nombre: string; tieneMeta: boolean; metaBase: number; metaDomFest: number }>
  ): string {
    if (!turnos || turnos.length === 0) {
      return `Clic para ver turnos de ${srv.nombre}`;
    }
    const resumen = turnos
      .map((t) => {
        if (!t.tieneMeta) return `${t.codigo} (${t.nombre})`;
        const df = srv.modalidadDias === 'TODOS_GUARDIA_FDS' && t.metaDomFest !== t.metaBase ? `, DF:${t.metaDomFest}` : '';
        return `${t.codigo}: ${t.metaBase}/día${df}`;
      })
      .join(' · ');
    return `Clic para desplegar turnos de ${srv.nombre}\n${resumen}`;
  }

  expandirTodosLosServicios(): void {
    if (this.serviciosExpandidos().size === this.servicios.length) {
      this.serviciosExpandidos.set(new Set());
    } else {
      this.serviciosExpandidos.set(new Set(this.servicios.map((s) => s.id)));
    }
  }

  obtenerEmpleadosDelServicio(servicioId: string): EmpleadoHospital[] {
    return (this.empleados || []).filter((e) => e.servicioBaseId === servicioId);
  }

  obtenerEmpleadosAgrupadosPorCargo(servicioId: string): { cargo: string; colaboradores: EmpleadoHospital[] }[] {
    const emps = this.obtenerEmpleadosDelServicio(servicioId);
    const grupos = new Map<string, EmpleadoHospital[]>();
    for (const emp of emps) {
      const cat = emp.categoria || 'Sin cargo asignado';
      const list = grupos.get(cat) || [];
      list.push(emp);
      grupos.set(cat, list);
    }
    return Array.from(grupos.entries())
      .map(([cargo, colaboradores]) => ({
        cargo,
        colaboradores: colaboradores.sort((a, b) => a.nombre.localeCompare(b.nombre)),
      }))
      .sort((a, b) => a.cargo.localeCompare(b.cargo));
  }

  esTurnoHabilitadoEnServicioForm(codigo: string): boolean {
    return this.nuevoServicioTurnosHabilitados.includes(codigo.toUpperCase());
  }

  etiquetaModalidadDias(mod?: string): string {
    if (mod === 'TODOS_24_7') return '🕒 Todos los días 24/7';
    if (mod === 'TODOS_GUARDIA_FDS') return '🏥 24/7 (Dom/Fest diferenciado)';
    if (mod === 'LUN_SAB_SIN_FESTIVOS') return '📅 Lunes a Sábado (Cierra Dom/Fest)';
    if (mod === 'LUN_VIE_HABILES') return '🏢 Lunes a Viernes Hábiles';
    return '🕒 Todos los días 24/7';
  }

  esCargoPermitidoEnServicioForm(categoriaId: string): boolean {
    return (this.nuevoServicioCargosPermitidosIds || []).includes(categoriaId);
  }

  estadoCompatibilidadCargos(
    srv1Id: string,
    srv2: ServicioHospitalario
  ): 'COMPATIBLE' | 'INCOMPATIBLE' | 'SIN_RESTRICCION' {
    const srv1 = (this.servicios || []).find((s) => s.id === srv1Id);
    if (!srv1 || !srv2 || srv1.id === srv2.id) return 'SIN_RESTRICCION';
    const ids1 = new Set(
      (srv1.cargosPermitidosIds?.length
        ? srv1.cargosPermitidosIds
        : (srv1.cargosPermitidos || []).map((c) => c.categoriaId)
      ).filter(Boolean)
    );
    const ids2 = new Set(
      (srv2.cargosPermitidosIds?.length
        ? srv2.cargosPermitidosIds
        : (srv2.cargosPermitidos || []).map((c) => c.categoriaId)
      ).filter(Boolean)
    );
    if (ids1.size === 0 || ids2.size === 0) return 'SIN_RESTRICCION';
    for (const id of ids1) {
      if (ids2.has(id)) return 'COMPATIBLE';
    }
    return 'INCOMPATIBLE';
  }

  alternarSeleccionColaborador(empleadoId: string): void {
    if (this.seleccionadosTraslado.has(empleadoId)) {
      this.seleccionadosTraslado.delete(empleadoId);
    } else {
      this.seleccionadosTraslado.add(empleadoId);
    }
  }

  obtenerSeleccionadosEnServicio(servicioId: string): string[] {
    const emps = this.obtenerEmpleadosDelServicio(servicioId);
    return emps.filter((e) => this.seleccionadosTraslado.has(e.id)).map((e) => e.id);
  }

  todosSeleccionadosEnServicio(servicioId: string): boolean {
    const emps = this.obtenerEmpleadosDelServicio(servicioId);
    return emps.length > 0 && emps.every((e) => this.seleccionadosTraslado.has(e.id));
  }

  alternarSeleccionTodosServicio(servicioId: string): void {
    const emps = this.obtenerEmpleadosDelServicio(servicioId);
    if (this.todosSeleccionadosEnServicio(servicioId)) {
      emps.forEach((e) => this.seleccionadosTraslado.delete(e.id));
    } else {
      emps.forEach((e) => this.seleccionadosTraslado.add(e.id));
    }
  }

  limpiarSeleccionServicio(servicioId: string): void {
    this.obtenerEmpleadosDelServicio(servicioId).forEach((e) =>
      this.seleccionadosTraslado.delete(e.id)
    );
  }

  cambiarServicioEmpleadoIndividual(empleadoId: string, servicioBaseId: string): void {
    if (!empleadoId || !servicioBaseId) return;
    this.seleccionadosTraslado.delete(empleadoId);
    this.adscribirEmpleadoAServicio.emit({ empleadoId, servicioBaseId });
  }

  ejecutarTrasladoLote(servicioOrigenId: string): void {
    const destino = this.destinoTrasladoPorServicio[servicioOrigenId];
    const ids = this.obtenerSeleccionadosEnServicio(servicioOrigenId);
    if (!destino || ids.length === 0) return;
    this.adscribirLoteAServicio.emit({ empleadoIds: ids, servicioBaseId: destino });
    ids.forEach((id) => this.seleccionadosTraslado.delete(id));
    this.destinoTrasladoPorServicio[servicioOrigenId] = '';
  }

  obtenerCfgMeta(codigo: string): TipoTurnoConfig | undefined {
    return this.catalogoTurnosMap[codigo];
  }

  /**
   * Unifica en una sola estructura los turnos operativos del servicio y su meta única diaria
   * para mostrarlos sin duplicación en el Directorio de Servicios.
   */
  obtenerTurnosConMetaUnificada(srv: ServicioHospitalario): Array<{
    codigo: string;
    nombre: string;
    horario: string;
    bgHex: string;
    textHex: string;
    borderHex: string;
    tieneMeta: boolean;
    metaBase: number;
    metaDomFest: number;
    tooltip: string;
  }> {
    const metasMap = new Map(
      (srv.metasPorTurno || []).map((m) => [m.codigoTurno.trim().toUpperCase(), m])
    );
    const turnosOp = this.obtenerTurnosOperativosServicio(srv);
    const resultado: Array<{
      codigo: string;
      nombre: string;
      horario: string;
      bgHex: string;
      textHex: string;
      borderHex: string;
      tieneMeta: boolean;
      metaBase: number;
      metaDomFest: number;
      tooltip: string;
    }> = [];

    for (const t of turnosOp) {
      const cod = t.codigo.toUpperCase();
      const tieneMeta = (t.horasOrdinarias || 0) > 0;
      const metaObj = metasMap.get(cod);
      const esNoche = Boolean(t.esNocturnoPesado || (t.horasNocturnas || 0) >= 6);
      const fallbackBase = esNoche ? (srv.reqNoche ?? 1) : (srv.reqDia ?? 1);
      const fallbackDom = esNoche ? (srv.reqNocheDomFest ?? fallbackBase) : (srv.reqDiaDomFest ?? fallbackBase);
      const metaBase = tieneMeta
        ? metaObj
          ? Math.max(0, Number(metaObj.esperadoBase ?? metaObj.minimoBase ?? 0))
          : fallbackBase
        : 0;
      const metaDomFest = tieneMeta
        ? metaObj
          ? Math.max(0, Number(metaObj.esperadoDomFest ?? metaObj.minimoDomFest ?? 0))
          : fallbackDom
        : 0;
      const dfTxt =
        srv.modalidadDias === 'TODOS_GUARDIA_FDS' ? ` | Dom/Fest: ${metaDomFest}` : '';
      resultado.push({
        codigo: cod,
        nombre: t.nombre,
        horario: t.horario || 'Descanso / Novedad',
        bgHex: t.bgHex || '#E0F2FE',
        textHex: t.textHex || '#0369A1',
        borderHex: t.borderHex || '#7DD3FC',
        tieneMeta,
        metaBase,
        metaDomFest,
        tooltip: tieneMeta
          ? `${cod} — ${t.nombre} (${t.horario}) • Meta requerida: ${metaBase}${dfTxt}`
          : `${cod} — ${t.nombre} (${t.horario})`,
      });
    }
    return resultado;
  }

  obtenerTurnosOperativosServicio(srv: ServicioHospitalario): TipoTurnoConfig[] {
    const codigosDescansoUniversal = new Set(['L', 'S', 'COMP', 'VAC', 'INC', 'LIC', 'FAM']);
    const codigos =
      srv.turnosHabilitados && srv.turnosHabilitados.length > 0
        ? srv.turnosHabilitados
        : ['M8', 'T8', 'N8', 'D12', 'G24'];
    return codigos
      .map((c) => this.catalogoTurnosMap[c.toUpperCase()])
      .filter((t): t is TipoTurnoConfig =>
        Boolean(
          t &&
            !t.esAusencia &&
            !t.esSistemaObligatorio &&
            !codigosDescansoUniversal.has(t.codigo.toUpperCase())
        )
      );
  }

  esCoordinadorDeServicio(srv: ServicioHospitalario, empleadoId: string): boolean {
    const ids = Array.isArray(srv?.coordinadoresIds) ? srv.coordinadoresIds : [];
    if (ids.includes(empleadoId)) return true;
    const emp = this.empleados.find((e) => e.id === empleadoId);
    return Boolean(emp && ids.includes(emp.documento));
  }

  obtenerCoordinadoresDelServicio(srv: ServicioHospitalario): EmpleadoHospital[] {
    const ids = new Set(Array.isArray(srv?.coordinadoresIds) ? srv.coordinadoresIds : []);
    if (ids.size === 0) return [];
    return (this.empleados || []).filter((e) => ids.has(e.id) || ids.has(e.documento));
  }
}
