import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PlanificadorCuadranteComponent } from './planificador-cuadrante.component';
import { ServicioHospitalario, TipoTurnoConfig } from '../../models';

describe('PlanificadorCuadranteComponent (Switch Compacto / Nombres y Horarios)', () => {
  const STORAGE_KEY = 'rafa_turnos_paleta_detallada';

  const servicioMock: ServicioHospitalario = {
    id: 'srv-1',
    codigo: 'URG',
    nombre: 'Urgencias',
    tipoAsistencia: 'URGENCIAS',
    reqDia: 2,
    reqNoche: 1,
  };

  const turnosMock: TipoTurnoConfig[] = [
    {
      codigo: 'M8',
      nombre: 'Mañana Ordinario',
      horario: '07:00 - 15:00',
      horasOrdinarias: 8,
      horasDiurnas: 8,
      horasNocturnas: 0,
      bgHex: '#dbeafe',
      textHex: '#1e40af',
      borderHex: '#93c5fd',
      esAusencia: false,
      esNocturnoPesado: false,
      descuentaBancoHoras: false,
    },
    {
      codigo: 'COMP',
      nombre: 'Compensatorio Banco',
      horario: '00:00 - 00:00',
      horasOrdinarias: 0,
      horasDiurnas: 0,
      horasNocturnas: 0,
      bgHex: '#ecfdf5',
      textHex: '#047857',
      borderHex: '#6ee7b7',
      esAusencia: false,
      esNocturnoPesado: false,
      descuentaBancoHoras: true,
      horasAmortizacionBanco: 8,
    },
    {
      codigo: 'VAC',
      nombre: 'Vacaciones Legales',
      horario: '00:00 - 00:00',
      horasOrdinarias: 0,
      horasDiurnas: 0,
      horasNocturnas: 0,
      bgHex: '#fdf2f8',
      textHex: '#be185d',
      borderHex: '#f9a8d4',
      esAusencia: true,
      esNocturnoPesado: false,
      descuentaBancoHoras: false,
    },
  ];

  let fixture: ComponentFixture<PlanificadorCuadranteComponent>;
  let component: PlanificadorCuadranteComponent;

  beforeEach(async () => {
    localStorage.removeItem(STORAGE_KEY);
    await TestBed.configureTestingModule({
      imports: [PlanificadorCuadranteComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(PlanificadorCuadranteComponent);
    component = fixture.componentInstance;
    component.servicioActual = servicioMock;
    component.servicioSeleccionadoId = 'srv-1';
    component.serviciosVisibles = [servicioMock];
    component.servicios = [servicioMock];
    component.listaTurnosPaleta = turnosMock;
    component.diasDelMes = [];
    component.filasCuadrante = [];
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
  });

  it('inicia en vista extendida con nombres y horarios visibles', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(component.paletaDetallada).toBeTrue();
    expect(el.querySelector('.palette-detail-panel')).not.toBeNull();
    expect(el.querySelector('.palette-compact-row')).toBeNull();
    const btnToCompact = el.querySelector('.btn-palette-toggle') as HTMLButtonElement;
    expect(btnToCompact.textContent).toContain('Vista compacta');
  });

  it('muestra la vista extendida en flujo con nombres y horarios y permite alternar a vista compacta opcional', () => {
    const emitSpy = spyOn(component.seleccionarPincel, 'emit');
    const el: HTMLElement = fixture.nativeElement;

    const panel = el.querySelector('.palette-detail-panel');
    expect(panel).not.toBeNull();
    expect(panel!.querySelector('.palette-detail-left-tools')).not.toBeNull();
    expect(panel!.querySelectorAll('.detail-tool-card').length).toBe(2);
    const groupDiurno = panel!.querySelector('.detail-family-group.group-diurno') as HTMLElement;
    const groupDescanso = panel!.querySelector('.detail-family-group.group-descanso') as HTMLElement;
    const groupAusencia = panel!.querySelector('.detail-family-group.group-ausencia') as HTMLElement;
    expect(groupDiurno).not.toBeNull();
    expect(groupDescanso).not.toBeNull();
    expect(groupAusencia).not.toBeNull();
    expect(getComputedStyle(groupDiurno).display).toBe('contents');
    expect(getComputedStyle(groupDescanso).display).toBe('contents');
    expect(getComputedStyle(groupAusencia).display).toBe('flex');
    expect(panel!.textContent).toContain('Mañana Ordinario');
    expect(panel!.textContent).toContain('07:00 - 15:00 · 8h');

    // Al seleccionar un turno permanece abierta sin flotar ni cerrar el panel
    const cardM8 = el.querySelector('.shift-detail-card') as HTMLButtonElement;
    expect(cardM8.style.backgroundColor).toBe('rgb(238, 245, 255)');
    cardM8.click();
    fixture.detectChanges();
    expect(emitSpy).toHaveBeenCalledWith('M8');
    expect(component.paletaDetallada).toBeTrue();
    expect(el.querySelector('.palette-detail-panel')).not.toBeNull();

    // Al pulsar "Vista compacta" cambia a 1 fila opcional
    const btnToCompact = el.querySelector('.btn-palette-toggle') as HTMLButtonElement;
    btnToCompact.click();
    fixture.detectChanges();
    expect(component.paletaDetallada).toBeFalse();
    expect(el.querySelector('.palette-compact-row')).not.toBeNull();
    expect(el.querySelector('.palette-detail-panel')).toBeNull();

    // Al pulsar "Vista extendida" regresa a la vista extendida
    const btnToDetail = el.querySelector('.btn-palette-toggle') as HTMLButtonElement;
    expect(btnToDetail.textContent).toContain('Vista extendida');
    btnToDetail.click();
    fixture.detectChanges();
    expect(component.paletaDetallada).toBeTrue();
    expect(el.querySelector('.palette-detail-panel')).not.toBeNull();
  });

  it('formatea correctamente la franja horaria y subtexto para turnos ordinarios, banco y ausencias', () => {
    expect(component.obtenerSubtextoHorarioPaleta(turnosMock[0])).toBe('07:00 - 15:00 · 8h');
    expect(component.obtenerSubtextoHorarioPaleta(turnosMock[1])).toBe('Amortiza 8h banco');
    expect(component.obtenerSubtextoHorarioPaleta(turnosMock[2])).toBe('Novedad Intranet');
  });

  it('no renderiza filas separadoras de cargo ni chip de empresa en el cuadrante y muestra la columna de meta efectiva sin h al lado del nombre', () => {
    component.filasCuadrante = [
      {
        empleado: {
          id: 'emp-1',
          nombre: 'Ana Pérez',
          categoria: 'Enfermería',
          horasContratoMes: 180,
          saldoBancoAnterior: 0,
          ultimoTurnoMesPrevio: 'L',
        },
        empresaCodigo: 'ESE',
        horasSemanalesAplicadas: 44,
        celdas: {},
        horasTrabajadas: 0,
        horasContratadasEfectivas: 180,
        horasOtrosServicios: 0,
        horasLocales: 0,
        hod: 0,
        hon: 0,
        hdfd: 0,
        hdfn: 0,
        diferenciaMes: 0,
        horasAmortizadasComp: 0,
        nuevoSaldoBanco: 0,
        conteoNoches: 0,
        conteoDomFest: 0,
        causaCompensatorioDominical: false,
      },
    ];
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('thead .col-sticky-emp')?.textContent?.trim()).toBe('Colaborador');
    expect(el.querySelectorAll('tbody tr.group-row').length).toBe(0);
    const empRowText = el.querySelector('tbody tr')?.textContent || '';
    expect(empRowText).toContain('Ana Pérez');
    expect(empRowText).not.toContain('Enfermería');
    expect(el.querySelector('.emp-empresa-chip')).toBeNull();
    const metaEfectivaVal = el.querySelector('tbody .col-meta-efectiva .meta-efectiva-val')?.textContent?.trim() || '';
    expect(metaEfectivaVal).toBe('180');
  });

  it('ubica los botones de deshacer y rehacer en la paleta derecha (compacta y extendida) y no en la barra superior', () => {
    const undoSpy = spyOn(component.deshacerUltimaAccion, 'emit');
    const redoSpy = spyOn(component.rehacerUltimaAccion, 'emit');
    component.pilaDeshacer = [{}];
    component.pilaRehacer = [{}];
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.toolbar-controls .undo-redo-cluster')).toBeNull();

    const detailCluster = el.querySelector('.thurni-palette-bar .palette-detail-actions .undo-redo-cluster');
    expect(detailCluster).not.toBeNull();
    const btnsDetail = detailCluster!.querySelectorAll('.btn-undo-action');
    expect(btnsDetail.length).toBe(2);
    (btnsDetail[0] as HTMLButtonElement).click();
    (btnsDetail[1] as HTMLButtonElement).click();
    expect(undoSpy).toHaveBeenCalledTimes(1);
    expect(redoSpy).toHaveBeenCalledTimes(1);

    (el.querySelector('.btn-palette-toggle') as HTMLButtonElement).click();
    fixture.detectChanges();

    const compactCluster = el.querySelector('.thurni-palette-bar .palette-mode-actions .undo-redo-cluster');
    expect(compactCluster).not.toBeNull();
    expect(compactCluster!.querySelectorAll('.btn-undo-action').length).toBe(2);
  });

  it('oculta el botón Hoy cuando esPeriodoActual es true y lo muestra cuando es false', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(component.esPeriodoActual).toBeTrue();
    expect(el.querySelector('.btn-hoy-period')).toBeNull();

    component.esPeriodoActual = false;
    fixture.detectChanges();
    const btnHoy = el.querySelector('.btn-hoy-period') as HTMLButtonElement | null;
    expect(btnHoy).not.toBeNull();
    expect(btnHoy!.textContent?.trim()).toBe('Hoy');
  });

  it('no renderiza el botón ni las filas legacy de franjas Día/Noche en el footer', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.btn-toggle-legacy-cov')).toBeNull();
    expect(el.querySelectorAll('.coverage-legacy-row').length).toBe(0);
  });

  it('muestra el periodo compacto (Nov 2026) con flechas < > y pastilla de estado debajo del cajón completo al publicar o cerrar', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.estado-cuadrante-badge')).toBeNull();
    expect(el.querySelector('.btn-cta-primary')).not.toBeNull();
    expect(el.querySelector('select.select-mes')).toBeNull();
    expect(el.querySelector('select.select-year')).toBeNull();

    component.mesSeleccionado = 11;
    component.anioSeleccionado = 2026;
    component.estadoCuadrante = 'BORRADOR';
    fixture.detectChanges();

    const periodDisplay = el.querySelector('.period-compact-display') as HTMLElement;
    expect(periodDisplay).not.toBeNull();
    expect(periodDisplay.textContent?.trim()).toBe('Nov 2026');
    expect(periodDisplay.classList.contains('is-published')).toBeFalse();
    expect(periodDisplay.classList.contains('is-locked')).toBeFalse();
    expect(el.querySelector('.stepper-pill-status')).toBeNull();

    component.estadoCuadrante = 'PUBLICADO';
    fixture.detectChanges();
    expect(periodDisplay.classList.contains('is-published')).toBeTrue();
    const pillPublished = el.querySelector('.stepper-pill-status.pill-published') as HTMLElement;
    expect(pillPublished).not.toBeNull();
    expect(pillPublished.textContent?.trim()).toBe('Publicado');

    component.estadoCuadrante = 'CERRADO_NOMINA';
    fixture.detectChanges();
    expect(periodDisplay.classList.contains('is-locked')).toBeTrue();
    const pillLocked = el.querySelector('.stepper-pill-status.pill-locked') as HTMLElement;
    expect(pillLocked).not.toBeNull();
    expect(pillLocked.textContent?.trim()).toBe('Cerrado');

    const navSpy = spyOn(component.navegarMes, 'emit');
    const navButtons = el.querySelectorAll('.month-stepper-toolbar .btn-nav-month');
    expect(navButtons.length).toBe(2);
    (navButtons[0] as HTMLButtonElement).click();
    (navButtons[1] as HTMLButtonElement).click();
    expect(navSpy).toHaveBeenCalledWith(-1);
    expect(navSpy).toHaveBeenCalledWith(1);
  });

  it('no renderiza el botón de Cambios en la barra superior', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.toggle-chip')).toBeNull();
    expect(el.querySelector('.toolbar-zone-tools')?.textContent || '').not.toContain('Cambios');
  });

  it('muestra el indicador compacto de Intranet sin texto largo y permite sincronizar al hacer clic', () => {
    const syncSpy = spyOn(component.sincronizarNovedadesIntranet, 'emit');
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.intranet-label')).toBeNull();
    const pill = el.querySelector('.intranet-status-pill') as HTMLButtonElement | null;
    expect(pill).not.toBeNull();
    expect(pill!.querySelector('.live-dot')).not.toBeNull();
    pill!.click();
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it('muestra el botón de Excel solo con ícono sin texto y emite exportarExcelNomina al pulsar', () => {
    const excelSpy = spyOn(component.exportarExcelNomina, 'emit');
    const el: HTMLElement = fixture.nativeElement;
    const btnExcel = el.querySelector('.btn-tool-excel') as HTMLButtonElement | null;
    expect(btnExcel).not.toBeNull();
    expect(btnExcel!.textContent?.trim()).toBe('');
    expect(btnExcel!.querySelector('svg.excel-icon-svg')).not.toBeNull();
    btnExcel!.click();
    expect(excelSpy).toHaveBeenCalledTimes(1);
  });

  it('limita el selector de servicio hospitalario activo a un máximo del 35% del encabezado y expone el nombre completo en el atributo title', () => {
    const el: HTMLElement = fixture.nativeElement;
    const toolbar = el.querySelector('.toolbar-controls') as HTMLElement | null;
    const wrapper = el.querySelector('.toolbar-zone-context .control-item-servicio') as HTMLElement | null;
    const select = el.querySelector('select.select-servicio') as HTMLSelectElement | null;
    expect(toolbar).not.toBeNull();
    expect(wrapper).not.toBeNull();
    expect(select).not.toBeNull();
    expect(wrapper!.getAttribute('title')).toContain('Urgencias (URG)');
    expect(select!.getAttribute('title')).toBe('Urgencias (URG)');

    toolbar!.style.width = '1000px';
    fixture.detectChanges();
    expect(select!.getBoundingClientRect().width).toBeLessThanOrEqual(350);
  });

  it('no renderiza el desplegable de filtro por cargo en la barra superior del planificador', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('select.select-cargo')).toBeNull();
    expect(el.querySelector('.toolbar-controls')?.textContent || '').not.toContain('Todos los cargos');
  });

  it('mantiene el selector de fecha centrado entre el servicio a la izquierda y las herramientas/gobernanza a la derecha', () => {
    const el: HTMLElement = fixture.nativeElement;
    const toolbar = el.querySelector('.toolbar-controls') as HTMLElement;
    const context = el.querySelector('.toolbar-zone-context') as HTMLElement;
    const period = el.querySelector('.toolbar-zone-period') as HTMLElement;
    const governance = el.querySelector('.toolbar-zone-governance') as HTMLElement;

    toolbar.style.width = '1200px';
    fixture.detectChanges();

    const toolbarRect = toolbar.getBoundingClientRect();
    const periodRect = period.getBoundingClientRect();
    const toolbarCenter = toolbarRect.left + toolbarRect.width / 2;
    const periodCenter = periodRect.left + periodRect.width / 2;

    expect(Math.abs(periodCenter - toolbarCenter)).toBeLessThanOrEqual(2);
    expect(context.getBoundingClientRect().right).toBeLessThanOrEqual(periodRect.left);
    expect(governance.getBoundingClientRect().left).toBeGreaterThanOrEqual(periodRect.right);
  });

  it('muestra badges numericos dinamicos en tarjetas editables, indicador de escritura y popover de guia de atajos', () => {
    const turnoL: TipoTurnoConfig = {
      codigo: 'L',
      nombre: 'Libre / Descanso',
      horario: '00:00 - 00:00',
      horasOrdinarias: 0,
      horasDiurnas: 0,
      horasNocturnas: 0,
      bgHex: '#f8fafc',
      textHex: '#64748b',
      borderHex: '#cbd5e1',
      esAusencia: false,
      esNocturnoPesado: false,
      descuentaBancoHoras: false,
    };
    component.listaTurnosPaleta = [...turnosMock, turnoL];
    component.bufferTecladoEstado = { texto: 'M', opciones: ['M6', 'M8'] };
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    // M8 -> 1, COMP -> 2, L -> 0 (VAC no recibe atajo)
    expect(component.obtenerAtajoTurno('M8')).toBe('1');
    expect(component.obtenerAtajoTurno('COMP')).toBe('2');
    expect(component.obtenerAtajoTurno('L')).toBe('0');
    expect(component.obtenerAtajoTurno('VAC')).toBeNull();

    const hints = Array.from(el.querySelectorAll('.shift-detail-card .detail-key-hint')).map((n) =>
      n.textContent?.trim(),
    );
    expect(hints).toEqual(['1', '2', '0']);
    expect(component.construirTooltipPaleta(turnosMock[0])).toContain('Tecla [1]');
    expect(component.construirTooltipPaleta(turnosMock[2])).not.toContain('Tecla [');

    // Indicador flotante de escritura directa (type-ahead)
    const hud = el.querySelector('.floating-typeahead-badge');
    expect(hud).not.toBeNull();
    expect(hud!.textContent).toContain('M6');
    expect(hud!.textContent).toContain('M8');

    // Popover de guía de atajos al pulsar ⌨️ y cierre con Escape
    expect(el.querySelector('.shortcuts-guide-popover')).toBeNull();
    const btnHelp = el.querySelector('.btn-shortcuts-help') as HTMLButtonElement;
    expect(btnHelp).not.toBeNull();
    btnHelp.click();
    fixture.detectChanges();

    const popover = el.querySelector('.shortcuts-guide-popover');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain('Atajos de teclado');
    expect(popover!.textContent).toContain('M8');
    expect(popover!.textContent).toContain('COMP');

    component.onEscapeDocument();
    fixture.detectChanges();
    expect(el.querySelector('.shortcuts-guide-popover')).toBeNull();
  });

  it('construye tooltips de celda compactos (Opción 1) conservando tooltip en celdas vacías y eliminando textos extensos', () => {
    const emp: any = { id: 'e1', nombre: 'Ana Pérez', categoria: 'Enfermería' };
    const diaNormal: any = { dia: 15, esDomingo: false, esSabado: false };
    const diaFestivo: any = { dia: 16, esDomingo: false, esSabado: false, festivo: { nombre: 'Independencia' } };
    const turnoAdm: TipoTurnoConfig = {
      ...turnosMock[0],
      codigo: 'ADM',
      nombre: 'Administrativo 8h',
      horario: '08:00 - 17:00',
      horaInicio: '08:00',
      horaFin: '17:00',
      recesoHabilitado: true,
      recesoRemunerado: false,
      recesoMaxSimultaneos: 1,
      recesoTandasJson: [{ orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', duracionMin: 60 }],
    };
    component.catalogoTurnosMap = {
      M8: turnosMock[0],
      COMP: turnosMock[1],
      ADM: turnoAdm,
    };
    component.servicios = [
      servicioMock,
      { id: 'srv-2', codigo: 'HOSP', nombre: 'Hospitalización', tipoAsistencia: 'HOSPITALIZACION', reqDia: 2, reqNoche: 1 },
    ];
    component.resumenSimultaneidadBreaks = {
      totalAlertas: 1,
      alertasPorDia: {},
      ocupacionPorClave: {
        '16::ADM::1': {
          orden: 1,
          etiqueta: 'T1',
          inicio: '12:00',
          fin: '13:00',
          empleadosIds: ['e1', 'e2'],
          asignados: 2,
          maxSimultaneos: 1,
          enAlerta: true,
        },
      },
    };

    // 1. Celda normal: 2 líneas limpias sin cargo ni etiqueta de familia
    const ttNormal = component.construirTooltipCelda(emp, diaNormal, { codigo: 'M8' });
    expect(ttNormal).toBe('Ana Pérez · Día 15\nM8 · Mañana Ordinario (07:00–15:00)');
    expect(ttNormal).not.toContain('Enfermería');

    // 2. Celda descanso 0h: sin horario ficticio
    const ttDesc = component.construirTooltipCelda(emp, diaNormal, { codigo: 'COMP' });
    expect(ttDesc).toBe('Ana Pérez · Día 15\nCOMP · Compensatorio Banco');

    // 3. Celda con festivo, break traslapado, fijada, apoyo y nota: todo compacto sin CST ni párrafos
    const ttFull = component.construirTooltipCelda(emp, diaFestivo, {
      codigo: 'ADM',
      fijada: true,
      esRotacion: true,
      nota: 'Cubre reunión',
      breakTandaOrden: 1,
    });
    expect(ttFull).toBe(
      'Ana Pérez · Día 16 · 🇨🇴 Independencia\n' +
        'ADM · Administrativo 8h (08:00–17:00)\n' +
        '🍽️ T1 12:00–13:00 · ⚠️ Traslape 2/1 · 📌 Fijada · 🔄 Apoyo\n' +
        '💬 Cubre reunión'
    );
    expect(ttFull).not.toContain('CST');

    // 4. Celda espejo en otro servicio
    const ttEspejo = component.construirTooltipCelda(emp, diaNormal, {
      codigo: 'M8',
      servicioEjecutorId: 'srv-2',
    });
    expect(ttEspejo).toBe('Ana Pérez · Día 15\n📍 M8 en Hospitalización (HOSP) · Solo lectura');

    // 5. Celda vacía conserva tooltip compacto
    const ttVacia = component.construirTooltipCelda(emp, diaNormal, undefined);
    expect(ttVacia).toBe('Ana Pérez · Día 15\nSin turno');

    // 6. Opción 2 visual: nunca tapa el código con .break-mini-tag y solo muestra .break-overlap-corner si hay traslape
    component.diasDelMes = [
      { dia: 15, letraDia: 'L', esDomingo: false, esSabado: false } as any,
      { dia: 16, letraDia: 'M', esDomingo: false, esSabado: false } as any,
    ];
    component.resumenSimultaneidadBreaks = {
      totalAlertas: 1,
      alertasPorDia: {},
      ocupacionPorClave: {
        '15::ADM::1': { orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', empleadosIds: ['e1'], asignados: 1, maxSimultaneos: 1, enAlerta: false },
        '16::ADM::1': { orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', empleadosIds: ['e1', 'e2'], asignados: 2, maxSimultaneos: 1, enAlerta: true },
      },
    };
    component.filasCuadrante = [
      {
        empleado: { id: 'e1', nombre: 'Ana Pérez', categoria: 'Enfermería', horasContratoMes: 180, saldoBancoAnterior: 0, ultimoTurnoMesPrevio: 'L' },
        celdas: {
          15: { codigo: 'ADM', breakTandaOrden: 1 },
          16: { codigo: 'ADM', breakTandaOrden: 1 },
        },
        horasTrabajadas: 16,
        horasContratadasEfectivas: 180,
        horasOtrosServicios: 0,
        horasLocales: 16,
        hod: 16, hon: 0, hdfd: 0, hdfn: 0,
        diferenciaMes: 0, horasAmortizadasComp: 0, nuevoSaldoBanco: 0,
        conteoNoches: 0, conteoDomFest: 0, causaCompensatorioDominical: false,
      },
    ];
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.break-mini-tag')).toBeNull();
    expect(el.querySelector('#celda-e1-15 .break-overlap-corner')).toBeNull();
    expect(el.querySelector('#celda-e1-16 .break-overlap-corner')).not.toBeNull();

    // 7. Pastilla de traslape break en el footer es clicable y emite rebalancearBreaksMes
    const balSpy = spyOn(component.rebalancearBreaksMes, 'emit');
    const pillBreak = el.querySelector('button.kpi-break-alerta') as HTMLButtonElement | null;
    expect(pillBreak).not.toBeNull();
    pillBreak!.click();
    expect(balSpy).toHaveBeenCalledTimes(1);
  });

  it('muestra los días hábiles del mes a la izquierda del periodo y las horas laborales del régimen predominante a la derecha (Opción A1)', () => {
    component.mesSeleccionado = 11;
    component.anioSeleccionado = 2026;
    component.filasCuadrante = [
      { empleado: { id: 'e1', nombre: 'Ana', horasContratoMes: 161 }, diasHabilesMes: 23, horasContratadasNominales: 161, horasSemanalesAplicadas: 42, empresaNombre: 'Temp Salud', celdas: {} },
      { empleado: { id: 'e2', nombre: 'Luis', horasContratoMes: 161 }, diasHabilesMes: 23, horasContratadasNominales: 161, horasSemanalesAplicadas: 42, empresaNombre: 'Temp Salud', celdas: {} },
      { empleado: { id: 'e3', nombre: 'Marta', horasContratoMes: 168.67 }, diasHabilesMes: 23, horasContratadasNominales: 168.67, horasSemanalesAplicadas: 44, empresaNombre: 'ESE Planta', celdas: {} },
    ];
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    const dhPill = el.querySelector('.period-stepper-row .period-meta-dh') as HTMLElement | null;
    const horasPill = el.querySelector('.period-stepper-row .period-meta-horas') as HTMLElement | null;
    const stepper = el.querySelector('.period-stepper-row .month-stepper-toolbar') as HTMLElement | null;
    expect(dhPill).not.toBeNull();
    expect(horasPill).not.toBeNull();
    expect(stepper).not.toBeNull();
    expect(dhPill!.querySelector('.pm-unit')?.textContent?.trim()).toBe('Días hábil');
    expect(dhPill!.querySelector('.pm-val')?.textContent?.trim()).toBe('23');
    expect(horasPill!.querySelector('.pm-unit')?.textContent?.trim()).toBe('Horas labor');
    expect(horasPill!.querySelector('.pm-val')?.textContent?.trim()).toBe('161h');
    expect(horasPill!.getAttribute('title')).toContain('Temp Salud');
    expect(horasPill!.getAttribute('title')).toContain('ESE Planta');
    // Orden visual: D.H. izquierda -> selector de mes -> Horas derecha
    expect(dhPill!.getBoundingClientRect().right).toBeLessThanOrEqual(stepper!.getBoundingClientRect().left);
    expect(horasPill!.getBoundingClientRect().left).toBeGreaterThanOrEqual(stepper!.getBoundingClientRect().right);
  });

  it('abre el Inspector de Celda con F2 global si hay celdaEnfocada aunque el foco esté fuera del td, e ignora inputs', () => {
    const inspectorSpy = spyOn(component.abrirInspectorCelda, 'emit');
    component.celdaEnfocada = { empId: 'e1', dia: 12 };
    fixture.detectChanges();

    // F2 en el documento (p. ej. foco en un botón del toolbar/footer) -> emite abrirInspectorCelda
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    expect(inspectorSpy).toHaveBeenCalledWith({ empId: 'e1', dia: 12 });

    // F2 mientras el usuario escribe en un <input> -> no abre inspector
    inspectorSpy.calls.reset();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    document.body.removeChild(input);
    expect(inspectorSpy).not.toHaveBeenCalled();
  });
});
