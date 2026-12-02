import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConfiguracionCatalogoTurnosComponent } from './configuracion-catalogo-turnos.component';

describe('ConfiguracionCatalogoTurnosComponent (Timeline Interactiva de Breaks)', () => {
  let fixture: ComponentFixture<ConfiguracionCatalogoTurnosComponent>;
  let component: ConfiguracionCatalogoTurnosComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ConfiguracionCatalogoTurnosComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(ConfiguracionCatalogoTurnosComponent);
    component = fixture.componentInstance;
    component.calc = {
      ordinarias: 8,
      horarioTexto: '07:00 - 16:00',
      minutosAlmuerzo: 60,
      diurnas: 8,
      nocturnas: 0,
    };
    component.turnoFormModoJornada = 'HORARIO';
    component.turnoFormHoraInicio = '07:00';
    component.turnoFormHoraFin = '16:00';
    component.modalAbierto.set(true);
    fixture.detectChanges();
  });

  it('oculta el bloque desplegable cuando recesoHabilitado=false y muestra barras arrastrables sin botones -5m/+5m al habilitarlo', () => {
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.break-collapsible-body')).toBeNull();

    component.turnoFormRecesoHabilitado = true;
    component.turnoFormRecesoRemunerado = false;
    component.turnoFormDuracionBreakMin = 60;
    component.turnoFormRecesoMaxSimultaneos = 1;
    component.turnoFormRecesoTandas = [
      { orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', duracionMin: 60 },
      { orden: 2, etiqueta: 'T2', inicio: '13:00', fin: '14:00', duracionMin: 60 },
    ];
    fixture.detectChanges();

    const body = el.querySelector('.break-collapsible-body') as HTMLElement | null;
    expect(body).not.toBeNull();
    expect(body!.querySelector('.break-timeline-track')).not.toBeNull();
    const bars = body!.querySelectorAll('.break-tanda-bar');
    expect(bars.length).toBe(2);
    expect(bars[0].textContent).toContain('T1');
    expect(bars[1].textContent).toContain('T2');

    const readoutChips = body!.querySelectorAll('.break-readout-chip');
    expect(readoutChips.length).toBe(2);
    expect(readoutChips[0].textContent).toContain('T1');
    expect(readoutChips[0].textContent).toContain('12:00 – 13:00');
    expect(readoutChips[1].textContent).toContain('13:00 – 14:00');

    // Presets de duración: 15m, 30m, 45m, 60m (sin 90m) y nunca botones -5m / +5m
    const botonesTexto = Array.from(body!.querySelectorAll('button')).map(
      (b) => b.textContent?.trim() || ''
    );
    expect(botonesTexto).toContain('15m');
    expect(botonesTexto).toContain('60m');
    expect(botonesTexto).not.toContain('90m');
    expect(botonesTexto.some((t) => t.includes('-5m') || t.includes('+5m'))).toBeFalse();
  });

  it('muestra indicador flotante en vivo y emite moverTandaBreak al enfocar con clic y usar ArrowRight', () => {
    const moveSpy = spyOn(component.moverTandaBreak, 'emit');
    component.turnoFormRecesoHabilitado = true;
    component.turnoFormRecesoTandas = [
      { orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', duracionMin: 60 },
    ];
    fixture.detectChanges();

    const bar = fixture.nativeElement.querySelector('.break-tanda-bar') as HTMLElement;
    bar.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, bubbles: true }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(bar);
    const callout = bar.querySelector('.break-live-callout');
    expect(callout).not.toBeNull();
    expect(callout!.textContent).toContain('T1: 12:00–13:00');

    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(moveSpy).toHaveBeenCalledWith({ orden: 1, nuevoInicioRelMin: 315 });
  });

  it('soporta selector nativo de espectro dentro de la paleta (Distribución 2)', () => {
    const colorSpy = spyOn(component.cambiarTurnoFormColorKey, 'emit');
    component.turnoFormCodigo = 'M8';
    component.turnoFormColorKey = 'AZUL_CIELO';
    component.temasColorTurno = [
      { key: 'AZUL_CIELO', nombre: 'Azul Mañana', bgHex: '#E0F2FE', textHex: '#0369A1', borderHex: '#7DD3FC' },
      { key: 'AMBAR_TARDE', nombre: 'Ámbar Tarde', bgHex: '#FEF08A', textHex: '#854D0E', borderHex: '#FACC15' },
    ];
    fixture.detectChanges();

    const swatches = fixture.nativeElement.querySelectorAll('.color-theme-swatch:not(.color-spectrum-trigger)');
    expect(swatches.length).toBe(2);
    swatches[1].click();
    expect(colorSpy).toHaveBeenCalledWith('AMBAR_TARDE');

    // Botón disparador dentro de la misma grilla
    const trigger = fixture.nativeElement.querySelector('.color-spectrum-trigger');
    expect(trigger).not.toBeNull();
    const nativeInput = fixture.nativeElement.querySelector('.color-native-input') as HTMLInputElement;
    expect(nativeInput).not.toBeNull();

    // Emisión por espectro
    component.onColorSpectrumChange('#10B981');
    expect(colorSpy).toHaveBeenCalledWith('#10B981');
  });

  it('muestra pastilla activa personalizada cuando el color seleccionado es un hex externo', () => {
    component.turnoFormCodigo = 'M8';
    component.turnoFormColorKey = '#FF5733';
    component.temasColorTurno = [
      { key: 'AZUL_CIELO', nombre: 'Azul Mañana', bgHex: '#E0F2FE', textHex: '#0369A1', borderHex: '#7DD3FC' },
    ];
    fixture.detectChanges();

    expect(component.esColorPersonalizado).toBeTrue();
    const customSwatch = fixture.nativeElement.querySelector('.custom-swatch');
    expect(customSwatch).not.toBeNull();
  });

  it('muestra todas las horas una a una en la línea de tiempo del receso', () => {
    component.turnoFormHoraInicio = '07:00';
    component.turnoFormHoraFin = '16:00';
    component.turnoFormModoJornada = 'HORARIO';
    expect(component.marcasHorariasTimeline.map((t) => t.label)).toEqual([
      '07:00',
      '08:00',
      '09:00',
      '10:00',
      '11:00',
      '12:00',
      '13:00',
      '14:00',
      '15:00',
      '16:00',
    ]);

    component.turnoFormModoJornada = 'GUARDIA_24H';
    const marcas24 = component.marcasHorariasTimeline;
    expect(marcas24.length).toBe(25);
    expect(marcas24[0].label).toBe('07');
    expect(marcas24[1].label).toBe('08');
    expect(marcas24[24].label).toBe('07');
  });

  it('envía los turnos archivados a la parte baja de la lista del catálogo', () => {
    component.listaTurnosCatalogo = [
      { codigo: 'G24', nombre: 'Guardia 24h', horario: '07:00 - 07:00 (+1)', horaInicio: '07:00', horaFin: '07:00', horasOrdinarias: 24, horasDiurnas: 13, horasNocturnas: 11, bgHex: '#FEE2E2', textHex: '#991B1B', borderHex: '#FCA5A5', esAusencia: false, esNocturnoPesado: true, descuentaBancoHoras: false, activo: false },
      { codigo: 'M8', nombre: 'Mañana 8h', horario: '07:00 - 15:00', horaInicio: '07:00', horaFin: '15:00', horasOrdinarias: 8, horasDiurnas: 8, horasNocturnas: 0, bgHex: '#E0F2FE', textHex: '#0369A1', borderHex: '#7DD3FC', esAusencia: false, esNocturnoPesado: false, descuentaBancoHoras: false, activo: true },
      { codigo: 'T8', nombre: 'Tarde 8h', horario: '15:00 - 23:00', horaInicio: '15:00', horaFin: '23:00', horasOrdinarias: 8, horasDiurnas: 4, horasNocturnas: 4, bgHex: '#FEF08A', textHex: '#854D0E', borderHex: '#FACC15', esAusencia: false, esNocturnoPesado: false, descuentaBancoHoras: false, activo: true },
    ];
    expect(component.turnosFiltrados.map((t) => t.codigo)).toEqual(['M8', 'T8', 'G24']);
  });

  it('integra tandas dentro de Pausa / Receso (11 columnas), usa switch en Paleta y solo lápiz para Editar', () => {
    component.modalAbierto.set(false);
    component.listaTurnosCatalogo = [
      {
        codigo: 'ADM',
        nombre: 'Administrativo Oficina 8h',
        horario: '08:00 - 17:00',
        horaInicio: '08:00',
        horaFin: '17:00',
        horasOrdinarias: 8,
        horasDiurnas: 8,
        horasNocturnas: 0,
        minutosAlmuerzo: 60,
        recesoHabilitado: true,
        recesoRemunerado: false,
        recesoMaxSimultaneos: 2,
        recesoTandasJson: [{ orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', duracionMin: 60 }],
        bgHex: '#F3F4F6',
        textHex: '#374151',
        borderHex: '#D1D5DB',
        esAusencia: false,
        esNocturnoPesado: false,
        descuentaBancoHoras: false,
        visibleEnPaleta: true,
        activo: true,
      },
    ];
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    const headers = Array.from(el.querySelectorAll('.catalogo-table thead th')).map((th) => th.textContent?.trim());
    expect(headers.length).toBe(11);
    expect(headers).not.toContain('Tandas');

    const pausaCell = el.querySelector('.catalogo-table tbody td.col-pausa');
    expect(pausaCell?.textContent).toContain('12:00–13:00');
    expect(pausaCell?.textContent).toContain('1 tanda · máx. 2');

    const switchBtn = el.querySelector('.catalogo-table tbody .btn-palette-switch') as HTMLButtonElement;
    expect(switchBtn).not.toBeNull();
    expect(switchBtn.classList.contains('active')).toBeTrue();

    const editBtn = el.querySelector('.catalogo-table tbody .btn-action-edit') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    expect(editBtn.textContent?.trim()).toBe('✏️');
  });

  it('ordena por defecto según el flujo operativo del hospital y permite ordenar clicando encabezados (manteniendo archivados abajo)', () => {
    const mk = (overrides: Record<string, any>) => ({
      codigo: 'X',
      nombre: 'Turno',
      horario: '07:00 - 15:00',
      horaInicio: '07:00',
      horaFin: '15:00',
      horasOrdinarias: 8,
      horasDiurnas: 8,
      horasNocturnas: 0,
      bgHex: '#E0F2FE',
      textHex: '#0369A1',
      borderHex: '#7DD3FC',
      esAusencia: false,
      esNocturnoPesado: false,
      descuentaBancoHoras: false,
      visibleEnPaleta: true,
      activo: true,
      ...overrides,
    });

    component.listaTurnosCatalogo = [
      mk({ codigo: 'VAC', nombre: 'Vacaciones', horaInicio: '00:00', horaFin: '23:59', horasOrdinarias: 0, horasDiurnas: 0, esAusencia: true }),
      mk({ codigo: 'G24', nombre: 'Guardia 24h', horaInicio: '07:00', horaFin: '07:00', horasOrdinarias: 24, horasDiurnas: 13, horasNocturnas: 11, esNocturnoPesado: true, activo: false }),
      mk({ codigo: 'N8', nombre: 'Noche 8h', horaInicio: '21:30', horaFin: '07:00', horasOrdinarias: 9, horasDiurnas: 1, horasNocturnas: 8 }),
      mk({ codigo: 'L', nombre: 'Libre', horaInicio: '00:00', horaFin: '23:59', horasOrdinarias: 0, horasDiurnas: 0 }),
      mk({ codigo: 'T8', nombre: 'Tarde 8h', horaInicio: '15:00', horaFin: '23:00', horasOrdinarias: 8, horasDiurnas: 4, horasNocturnas: 4 }),
      mk({ codigo: 'M8', nombre: 'Mañana 8h', horaInicio: '07:00', horaFin: '15:00', horasOrdinarias: 8, horasDiurnas: 8 }),
      mk({ codigo: 'MD', nombre: 'Madrugada 8h', horaInicio: '06:00', horaFin: '14:00', horasOrdinarias: 8, horasDiurnas: 8 }),
      mk({ codigo: 'M6', nombre: 'Mañana 6h', horaInicio: '07:00', horaFin: '13:00', horasOrdinarias: 6, horasDiurnas: 6 }),
      mk({ codigo: 'D12', nombre: 'Diurna 12h', horaInicio: '07:00', horaFin: '19:00', horasOrdinarias: 12, horasDiurnas: 12 }),
      mk({ codigo: 'N5', nombre: 'Vespertino Nocturno', horaInicio: '18:00', horaFin: '23:00', horasOrdinarias: 5, horasDiurnas: 1, horasNocturnas: 4 }),
      mk({ codigo: 'COMP', nombre: 'Compensatorio', horaInicio: '00:00', horaFin: '23:59', horasOrdinarias: 0, horasDiurnas: 0, descuentaBancoHoras: true }),
      mk({ codigo: 'LE', nombre: 'Libre Especial', horaInicio: '00:00', horaFin: '23:59', horasOrdinarias: 0, horasDiurnas: 0 }),
    ];

    // 1. Orden operativo natural: Diurnos (T8 4d/4n se queda en Diurnos) -> Guardias/Noches (N5 1d/4n entra por mayoría nocturna) -> Descansos -> Ausencias -> Archivados
    expect(component.turnosFiltrados.map((t) => t.codigo)).toEqual([
      'MD', 'M6', 'M8', 'T8', 'D12', 'N5', 'N8', 'L', 'COMP', 'LE', 'VAC', 'G24',
    ]);

    // 1b. Pestaña Guardias y Noches incluye turnos de mayoría nocturna como N5 (18:00-23:00) y N8, pero no T8 (4d/4n)
    component.filtroFamiliaTurno = 'GUARDIAS';
    expect(component.turnosFiltrados.map((t) => t.codigo)).toEqual(['D12', 'N5', 'N8', 'G24']);
    component.filtroFamiliaTurno = 'TODOS';

    // 2. Clic en columna Duración: asc -> desc -> vuelve al orden operativo (G24 archivado siempre al final)
    component.alternarOrdenColumna('duracion');
    expect(component.direccionOrden).toBe('asc');
    expect(component.turnosFiltrados[component.turnosFiltrados.length - 1].codigo).toBe('G24');
    expect(component.turnosFiltrados[0].horasOrdinarias).toBe(0);

    component.alternarOrdenColumna('duracion');
    expect(component.direccionOrden).toBe('desc');
    expect(component.turnosFiltrados[0].codigo).toBe('D12');
    expect(component.turnosFiltrados[component.turnosFiltrados.length - 1].codigo).toBe('G24');

    // 3er clic restablece el orden natural
    component.alternarOrdenColumna('duracion');
    expect(component.columnaOrden).toBeNull();
    expect(component.turnosFiltrados.map((t) => t.codigo)).toEqual([
      'MD', 'M6', 'M8', 'T8', 'D12', 'N5', 'N8', 'L', 'COMP', 'LE', 'VAC', 'G24',
    ]);
  });
});
