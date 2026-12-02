import {
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  CeldaAsignacion,
  CodigoTurno,
  EmpleadoHospital,
  MenuContextualCeldaState,
  ServicioHospitalario,
  TipoTurnoConfig,
} from '../../models';
import { obtenerTandasBreakDeTurno } from '../../calculo-turnos.helper';
import { esCodigoExoneracionContrato } from '../../shared/liquidacion-horas';
import { ResumenTandasBreakDia } from '../../stores/cuadrante.store';

@Component({
  selector: 'app-celda-menu-contextual',
  standalone: true,
  imports: [CommonModule],
  styleUrl: './celda-menu-contextual.component.css',
  template: `
    @if (menuState) {
      <div
        #menuPanel
        class="celda-context-menu"
        role="menu"
        aria-label="Acciones rápidas de celda"
        [style.left.px]="posX"
        [style.top.px]="posY"
        (contextmenu)="$event.preventDefault()">
        <div class="cm-header">
          <div class="cm-emp-row">
            <span class="cm-emp-name" [title]="empleado?.nombre || 'Colaborador'">
              {{ empleado?.nombre || 'Colaborador' }}
            </span>
            <span class="cm-day-pill">Día {{ menuState.dia }}</span>
          </div>
          <div class="cm-status-row">
            <span
              class="cm-shift-pill"
              [style.background-color]="cfgActual?.bgHex || '#f1f5f9'"
              [style.color]="cfgActual?.textHex || '#334155'"
              [style.border-color]="cfgActual?.borderHex || '#cbd5e1'">
              {{ celda?.codigo || 'Sin turno' }}
            </span>
            @if (esFijada) {
              <span class="cm-tag tag-pin" title="Protegida contra cambios automáticos y permutas">📌 Fijada</span>
            }
            @if (esAusencia) {
              <span class="cm-tag tag-lock">🔒 Ausencia</span>
            }
            @if (esCeldaEspejo) {
              <span class="cm-tag tag-mirror">📍 {{ nombreServicioEjecutor }}</span>
            }
            @if (esCerrado) {
              <span class="cm-tag tag-closed">🔒 Cerrado</span>
            }
            @if (celda?.nota) {
              <span class="cm-tag tag-note" [title]="celda?.nota || ''">💬 Nota</span>
            }
            @if (infoBreakActual; as brk) {
              <span
                class="cm-tag tag-break"
                [class.is-overlap]="brk.enAlerta"
                [title]="'Break ' + brk.etiqueta + ' (' + brk.inicio + '–' + brk.fin + ') · ' + (brk.remunerado ? 'Pagado' : 'Descontado')">
                🍽️ {{ brk.etiqueta }} {{ brk.inicio }}–{{ brk.fin }}
              </span>
            }
          </div>
        </div>

        @if (!esSoloLecturaPortal) {
          <div class="cm-quick-section">
            <div class="cm-section-label">
              Asignación rápida
              @if (esFijada) {
                <span class="cm-blocked-hint">(desfija primero)</span>
              }
            </div>
            <div class="cm-shifts-grid">
              @for (t of turnosRapidos; track t.codigo) {
                <button
                  type="button"
                  role="menuitem"
                  class="cm-shift-chip"
                  [class.active]="celda?.codigo === t.codigo"
                  [disabled]="!puedeEditarTurno || celda?.codigo === t.codigo"
                  [style.background-color]="t.bgHex"
                  [style.color]="t.textHex"
                  [style.border-color]="t.borderHex"
                  [title]="t.nombre + ' (' + t.horario + ')'"
                  (click)="onAplicarTurno(t.codigo)">
                  {{ t.codigo }}
                </button>
              }
            </div>
          </div>

          @if (mostrarSelectorTandasBreak) {
            <div class="cm-divider"></div>
            <div class="cm-break-section">
              <div class="cm-break-head">
                <span class="cm-section-label">
                  🍽️ Tanda de break
                </span>
                @if (tieneAlertaBreakDia && !esCerrado) {
                  <button
                    type="button"
                    role="menuitem"
                    class="cm-balance-mini-btn"
                    title="Redistribuir automáticamente las tandas de break del servicio en este día"
                    (click)="onRebalancearBreaksDia()">
                    ⚖️ Balancear
                  </button>
                }
              </div>
              <div class="cm-tandas-grid">
                @for (t of tandasBreakMenu; track t.orden) {
                  <button
                    type="button"
                    role="menuitem"
                    class="cm-tanda-btn"
                    [class.is-active]="t.orden === infoBreakActual?.orden"
                    [class.is-overlap]="t.enAlerta"
                    [disabled]="!puedeEditarTurno || t.orden === infoBreakActual?.orden"
                    [title]="t.etiqueta + ': ' + t.inicio + '–' + t.fin + (t.conOcupacion ? ' (' + t.asignados + '/' + t.maxSimultaneos + ' simult.)' : '')"
                    (click)="onSeleccionarTandaBreak(t.orden)">
                    <span class="cmt-ord">{{ t.etiqueta }}</span>
                    <span class="cmt-time font-mono">{{ t.inicio }}–{{ t.fin }}</span>
                    @if (t.conOcupacion) {
                      <span class="cmt-occ" [class.is-over]="t.enAlerta">{{ t.asignados }}/{{ t.maxSimultaneos }}</span>
                    }
                  </button>
                }
              </div>
            </div>
          }

          <div class="cm-divider"></div>

          <button
            type="button"
            role="menuitem"
            class="cm-action-btn"
            [disabled]="!puedeAlternarFijacion"
            (click)="onAlternarFijacion()">
            <span class="cm-act-icon">{{ esFijada ? '🔓' : '📌' }}</span>
            <span>{{ esFijada ? 'Desfijar celda' : 'Fijar celda' }}</span>
          </button>

          @if (mostrarRevertirPrevisto) {
            <button
              type="button"
              role="menuitem"
              class="cm-action-btn"
              [disabled]="!puedeEditarTurno"
              (click)="onRevertirAPrevisto()">
              <span class="cm-act-icon">↩️</span>
              <span>Revertir a previsto ({{ celda?.previsto || 'Vacío' }})</span>
            </button>
          }

          @if (celda?.codigo) {
            <button
              type="button"
              role="menuitem"
              class="cm-action-btn"
              [disabled]="!puedeEditarTurno"
              (click)="onAplicarTurno('')">
              <span class="cm-act-icon">🧹</span>
              <span>Limpiar celda</span>
            </button>
          }

          <button
            type="button"
            role="menuitem"
            class="cm-action-btn"
            (click)="onAbrirDrawer('NOTA')">
            <span class="cm-act-icon">💬</span>
            <span>{{ celda?.nota ? 'Editar nota de celda...' : 'Agregar nota de celda...' }}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            class="cm-action-btn"
            [disabled]="!puedeAbrirApoyo"
            (click)="onAbrirDrawer('APOYO')">
            <span class="cm-act-icon">🔄</span>
            <span>Apoyo puntual 1 día...</span>
          </button>

          <div class="cm-divider"></div>
        } @else {
          <button
            type="button"
            role="menuitem"
            class="cm-action-btn"
            [disabled]="!puedePermutar"
            (click)="onProponerPermuta()">
            <span class="cm-act-icon">🔄</span>
            <span>Proponer Permuta este día</span>
          </button>
          @if (!puedePermutar && motivoNoPermuta) {
            <div class="cm-readonly-note">{{ motivoNoPermuta }}</div>
          }
          <div class="cm-divider"></div>
        }

        <button
          type="button"
          role="menuitem"
          class="cm-action-btn cm-action-primary"
          (click)="onAbrirDrawer()">
          <span class="cm-act-icon">🔍</span>
          <span>Ver detalle e historial (F2)</span>
        </button>
      </div>
    }
  `,
})
export class CeldaMenuContextualComponent implements OnChanges {
  @ViewChild('menuPanel') menuPanelRef?: ElementRef<HTMLDivElement>;

  @Input() menuState: MenuContextualCeldaState | null = null;
  @Input() empleado?: EmpleadoHospital;
  @Input() celda?: CeldaAsignacion;
  @Input() servicioActual?: ServicioHospitalario;
  @Input() servicios: ServicioHospitalario[] = [];
  @Input() turnosPaleta: TipoTurnoConfig[] = [];
  @Input() catalogoTurnosMap: Record<string, TipoTurnoConfig> = {};
  @Input() estadoCuadrante = 'BORRADOR';
  @Input() esColaborador = false;
  @Input() resumenTandasBreakDia: ResumenTandasBreakDia | null = null;

  @Output() cerrar = new EventEmitter<void>();
  @Output() aplicarTurno = new EventEmitter<{ empId: string; dia: number; codigo: CodigoTurno }>();
  @Output() revertirAPrevisto = new EventEmitter<{ empId: string; dia: number }>();
  @Output() alternarFijacion = new EventEmitter<{ empId: string; dia: number }>();
  @Output() cambiarBreakTanda = new EventEmitter<{ empId: string; dia: number; tandaOrden: number }>();
  @Output() rebalancearBreaksDia = new EventEmitter<{ dia: number; codigoTurno?: string }>();
  @Output() abrirDrawer = new EventEmitter<{
    empId: string;
    dia: number;
    origenVista: 'PLANIFICADOR' | 'PORTAL';
    focoSeccion?: 'NOTA' | 'APOYO' | 'EDICION';
  }>();
  @Output() seleccionarPermutaDia = new EventEmitter<number>();

  posX = 12;
  posY = 12;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['menuState'] && this.menuState) {
      this.aplicarPosicionInicial(this.menuState);
      setTimeout(() => this.ajustarDentroViewport(), 0);
    }
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent): void {
    if (!this.menuState) return;
    const panel = this.menuPanelRef?.nativeElement;
    if (panel && event.target instanceof Node && panel.contains(event.target)) {
      return;
    }
    this.cerrar.emit();
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(event: KeyboardEvent): void {
    if (!this.menuState) return;
    event.preventDefault();
    event.stopPropagation();
    this.cerrar.emit();
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    if (this.menuState) {
      this.ajustarDentroViewport();
    }
  }

  @HostListener('window:scroll')
  onWindowScroll(): void {
    if (this.menuState) {
      this.cerrar.emit();
    }
  }

  private aplicarPosicionInicial(state: MenuContextualCeldaState): void {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    this.posX = Math.max(8, Math.min(state.clientX, vw - 290));
    this.posY = Math.max(8, Math.min(state.clientY, vh - 340));
  }

  private ajustarDentroViewport(): void {
    const state = this.menuState;
    const el = this.menuPanelRef?.nativeElement;
    if (!state || !el || typeof window === 'undefined') return;

    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;

    let x = state.clientX;
    let y = state.clientY;
    if (x + rect.width + margin > vw) {
      x = Math.max(margin, state.clientX - rect.width);
      if (x + rect.width + margin > vw) {
        x = Math.max(margin, vw - rect.width - margin);
      }
    }
    if (y + rect.height + margin > vh) {
      y = Math.max(margin, state.clientY - rect.height);
      if (y + rect.height + margin > vh) {
        y = Math.max(margin, vh - rect.height - margin);
      }
    }
    this.posX = Math.round(x);
    this.posY = Math.round(y);
  }

  get cfgActual(): TipoTurnoConfig | undefined {
    return this.celda?.codigo ? this.catalogoTurnosMap[this.celda.codigo] : undefined;
  }

  get infoBreakActual(): {
    orden: number;
    etiqueta: string;
    inicio: string;
    fin: string;
    remunerado: boolean;
    enAlerta: boolean;
  } | null {
    if (!this.cfgActual || !this.cfgActual.recesoHabilitado || this.esAusencia) {
      return null;
    }
    const tandas = obtenerTandasBreakDeTurno(this.cfgActual);
    if (tandas.length === 0) return null;
    const orden = this.celda?.breakTandaOrden ?? tandas[0].orden;
    const tMatch = tandas.find((t) => t.orden === orden) || tandas[0];
    const resumenTanda = this.resumenTandasBreakDia?.tandas?.find((t) => t.orden === tMatch.orden);
    return {
      orden: tMatch.orden,
      etiqueta: tMatch.etiqueta || `T${tMatch.orden}`,
      inicio: this.celda?.breakInicio || tMatch.inicio,
      fin: this.celda?.breakFin || tMatch.fin,
      remunerado: Boolean(this.cfgActual.recesoRemunerado),
      enAlerta: Boolean(resumenTanda?.enAlerta),
    };
  }

  get tandasBreakMenu(): Array<{
    orden: number;
    etiqueta: string;
    inicio: string;
    fin: string;
    asignados: number;
    maxSimultaneos: number;
    enAlerta: boolean;
    conOcupacion: boolean;
  }> {
    if (!this.cfgActual || !this.cfgActual.recesoHabilitado || this.esAusencia) {
      return [];
    }
    const cod = (this.celda?.codigo || '').trim().toUpperCase();
    if (
      this.resumenTandasBreakDia &&
      this.resumenTandasBreakDia.tandas.length > 0 &&
      (!this.resumenTandasBreakDia.codigoTurno ||
        this.resumenTandasBreakDia.codigoTurno.trim().toUpperCase() === cod)
    ) {
      return this.resumenTandasBreakDia.tandas.map((t) => ({
        orden: t.orden,
        etiqueta: t.etiqueta || `T${t.orden}`,
        inicio: t.inicio,
        fin: t.fin,
        asignados: t.asignados,
        maxSimultaneos: t.maxSimultaneos,
        enAlerta: t.enAlerta,
        conOcupacion: true,
      }));
    }
    const maxSim = Math.max(1, Number(this.cfgActual.recesoMaxSimultaneos) || 1);
    return obtenerTandasBreakDeTurno(this.cfgActual).map((t) => ({
      orden: t.orden,
      etiqueta: t.etiqueta || `T${t.orden}`,
      inicio: t.inicio,
      fin: t.fin,
      asignados: 0,
      maxSimultaneos: maxSim,
      enAlerta: false,
      conOcupacion: false,
    }));
  }

  get mostrarSelectorTandasBreak(): boolean {
    return (
      !this.esSoloLecturaPortal &&
      !this.esCeldaEspejo &&
      !this.esAusencia &&
      Boolean(this.infoBreakActual) &&
      this.tandasBreakMenu.length > 1
    );
  }

  get tieneAlertaBreakDia(): boolean {
    return Boolean(this.resumenTandasBreakDia?.tieneAlerta);
  }

  get esSoloLecturaPortal(): boolean {
    return this.esColaborador || this.menuState?.origenVista === 'PORTAL';
  }

  get esAusencia(): boolean {
    return Boolean(this.cfgActual?.esAusencia || esCodigoExoneracionContrato(this.celda?.codigo));
  }

  get esCerrado(): boolean {
    return this.estadoCuadrante === 'CERRADO_NOMINA';
  }

  get esFijada(): boolean {
    return Boolean(this.celda?.fijada);
  }

  get esCeldaEspejo(): boolean {
    if (this.menuState?.origenVista !== 'PLANIFICADOR') return false;
    const cod = (this.celda?.codigo || '').trim().toUpperCase();
    if (!cod || cod === 'L' || this.esAusencia) return false;
    return Boolean(
      this.celda?.servicioEjecutorId &&
        this.servicioActual?.id &&
        this.celda.servicioEjecutorId !== this.servicioActual.id
    );
  }

  get nombreServicioEjecutor(): string {
    const srv = this.servicios.find((s) => s.id === this.celda?.servicioEjecutorId);
    return srv?.codigo || srv?.nombre || 'Otro servicio';
  }

  get puedeAlternarFijacion(): boolean {
    return !this.esSoloLecturaPortal && !this.esCerrado && !this.esAusencia && !this.esCeldaEspejo;
  }

  get puedeEditarTurno(): boolean {
    return this.puedeAlternarFijacion && !this.esFijada;
  }

  get puedeAbrirApoyo(): boolean {
    return !this.esSoloLecturaPortal && !this.esCerrado && !this.esAusencia && !this.esFijada;
  }

  get mostrarRevertirPrevisto(): boolean {
    return (
      !this.esSoloLecturaPortal &&
      this.celda?.previsto !== undefined &&
      (this.celda.codigo || '') !== (this.celda.previsto || '')
    );
  }

  get turnosRapidos(): TipoTurnoConfig[] {
    const filtrados = (this.turnosPaleta || []).filter(
      (t) =>
        t.activo !== false &&
        !t.esAusencia &&
        !esCodigoExoneracionContrato(t.codigo) &&
        t.codigo !== 'BLANCO' &&
        t.codigo !== 'L'
    );
    const seleccionados = filtrados.slice(0, 6);
    const turnoL = this.catalogoTurnosMap['L'];
    return turnoL ? [...seleccionados, turnoL] : seleccionados;
  }

  get puedePermutar(): boolean {
    return (
      this.estadoCuadrante === 'PUBLICADO' &&
      Boolean(this.celda?.codigo) &&
      !this.esAusencia &&
      !this.cfgActual?.bloqueaPermutas &&
      !this.esFijada
    );
  }

  get motivoNoPermuta(): string {
    if (this.estadoCuadrante !== 'PUBLICADO') return 'Disponible solo cuando el cuadrante esté Publicado.';
    if (!this.celda?.codigo) return 'Sin turno asignado en este día.';
    if (this.esAusencia) return 'Bloqueado por novedad oficial de RRHH.';
    if (this.cfgActual?.bloqueaPermutas) return 'Tipo de turno restringido para permuta.';
    if (this.esFijada) return '📌 Celda fijada por coordinación.';
    return '';
  }

  onAplicarTurno(codigo: CodigoTurno): void {
    if (!this.menuState || !this.puedeEditarTurno) return;
    this.aplicarTurno.emit({
      empId: this.menuState.empId,
      dia: this.menuState.dia,
      codigo,
    });
    this.cerrar.emit();
  }

  onRevertirAPrevisto(): void {
    if (!this.menuState || !this.puedeEditarTurno) return;
    this.revertirAPrevisto.emit({
      empId: this.menuState.empId,
      dia: this.menuState.dia,
    });
    this.cerrar.emit();
  }

  onAlternarFijacion(): void {
    if (!this.menuState || !this.puedeAlternarFijacion) return;
    this.alternarFijacion.emit({
      empId: this.menuState.empId,
      dia: this.menuState.dia,
    });
    this.cerrar.emit();
  }

  onSeleccionarTandaBreak(tandaOrden: number): void {
    if (!this.menuState || !this.puedeEditarTurno) return;
    this.cambiarBreakTanda.emit({
      empId: this.menuState.empId,
      dia: this.menuState.dia,
      tandaOrden,
    });
    this.cerrar.emit();
  }

  onRebalancearBreaksDia(): void {
    if (!this.menuState || this.esSoloLecturaPortal || this.esCerrado) return;
    this.rebalancearBreaksDia.emit({
      dia: this.menuState.dia,
      codigoTurno: this.celda?.codigo || undefined,
    });
    this.cerrar.emit();
  }

  onAbrirDrawer(focoSeccion?: 'NOTA' | 'APOYO' | 'EDICION'): void {
    if (!this.menuState) return;
    this.abrirDrawer.emit({
      empId: this.menuState.empId,
      dia: this.menuState.dia,
      origenVista: this.menuState.origenVista,
      focoSeccion,
    });
    this.cerrar.emit();
  }

  onProponerPermuta(): void {
    if (!this.menuState || !this.puedePermutar) return;
    this.seleccionarPermutaDia.emit(this.menuState.dia);
    this.cerrar.emit();
  }
}
