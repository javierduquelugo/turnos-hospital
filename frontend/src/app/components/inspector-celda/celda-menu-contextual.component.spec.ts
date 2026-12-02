import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CeldaMenuContextualComponent } from './celda-menu-contextual.component';
import {
  CATALOGO_TURNOS,
  EmpleadoHospital,
  ServicioHospitalario,
  TipoTurnoConfig,
} from '../../models';

describe('CeldaMenuContextualComponent (Selector rápido de tandas de break)', () => {
  let fixture: ComponentFixture<CeldaMenuContextualComponent>;
  let component: CeldaMenuContextualComponent;

  const turnoTandas: TipoTurnoConfig = {
    ...CATALOGO_TURNOS['ADM'],
    codigo: 'ADM_B',
    nombre: 'Admin Tandas',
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
  };

  const turnoUnaTanda: TipoTurnoConfig = {
    ...turnoTandas,
    codigo: 'ADM_1',
    recesoTandasJson: [
      { orden: 1, etiqueta: 'T1', inicio: '12:00', fin: '13:00', duracionMin: 60 },
    ],
  };

  const empleadoMock: EmpleadoHospital = {
    id: 'e1',
    documento: '101',
    nombre: 'Ana López',
    categoria: 'Enfermero(a)',
    servicioBaseId: 'srv-1',
    horasContratoMes: 168,
    saldoBancoAnterior: 0,
    ultimoTurnoMesPrevio: 'L',
  };

  const srvMock: ServicioHospitalario = {
    id: 'srv-1',
    codigo: 'URG',
    nombre: 'Urgencias',
    tipoAsistencia: 'URGENCIAS',
    reqDia: 2,
    reqNoche: 1,
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CeldaMenuContextualComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(CeldaMenuContextualComponent);
    component = fixture.componentInstance;
    component.empleado = empleadoMock;
    component.servicioActual = srvMock;
    component.servicios = [srvMock];
    component.catalogoTurnosMap = {
      ...CATALOGO_TURNOS,
      ADM_B: turnoTandas,
      ADM_1: turnoUnaTanda,
    };
    component.turnosPaleta = [turnoTandas, CATALOGO_TURNOS['M8']];
    component.estadoCuadrante = 'BORRADOR';
    component.celda = {
      codigo: 'ADM_B',
      previsto: 'ADM_B',
      servicioEjecutorId: 'srv-1',
      breakTandaOrden: 1,
      breakInicio: '12:00',
      breakFin: '13:00',
    };
    component.resumenTandasBreakDia = {
      dia: 10,
      codigoTurno: 'ADM_B',
      recesoHabilitado: true,
      recesoRemunerado: false,
      maxSimultaneos: 1,
      totalColaboradoresTurno: 2,
      tieneAlerta: true,
      tandas: [
        {
          orden: 1,
          etiqueta: 'T1',
          inicio: '12:00',
          fin: '13:00',
          asignados: 2,
          maxSimultaneos: 1,
          enAlerta: true,
          empleadosIds: ['e1', 'e2'],
        },
        {
          orden: 2,
          etiqueta: 'T2',
          inicio: '13:00',
          fin: '14:00',
          asignados: 0,
          maxSimultaneos: 1,
          enAlerta: false,
          empleadosIds: [],
        },
      ],
    };
    component.menuState = {
      empId: 'e1',
      dia: 10,
      clientX: 200,
      clientY: 200,
      origenVista: 'PLANIFICADOR',
    };
    fixture.detectChanges();
  });

  it('muestra las tandas de break con ocupación, emite cambiarBreakTanda y permite balancear el día', () => {
    const breakSpy = spyOn(component.cambiarBreakTanda, 'emit');
    const balSpy = spyOn(component.rebalancearBreaksDia, 'emit');
    const closeSpy = spyOn(component.cerrar, 'emit');
    const el: HTMLElement = fixture.nativeElement;

    const tagBreak = el.querySelector('.cm-tag.tag-break') as HTMLElement | null;
    expect(tagBreak).not.toBeNull();
    expect(tagBreak!.classList.contains('is-overlap')).toBeTrue();
    expect(tagBreak!.textContent).toContain('T1 12:00–13:00');

    const botones = el.querySelectorAll('.cm-tanda-btn') as NodeListOf<HTMLButtonElement>;
    expect(botones.length).toBe(2);
    expect(botones[0].classList.contains('is-active')).toBeTrue();
    expect(botones[0].disabled).toBeTrue();
    expect(botones[0].textContent).toContain('2/1');
    expect(botones[1].disabled).toBeFalse();
    expect(botones[1].textContent).toContain('0/1');

    botones[1].click();
    expect(breakSpy).toHaveBeenCalledWith({ empId: 'e1', dia: 10, tandaOrden: 2 });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    const btnBal = el.querySelector('.cm-balance-mini-btn') as HTMLButtonElement | null;
    expect(btnBal).not.toBeNull();
    btnBal!.click();
    expect(balSpy).toHaveBeenCalledWith({ dia: 10, codigoTurno: 'ADM_B' });
    expect(closeSpy).toHaveBeenCalledTimes(2);
  });

  it('deshabilita cambio de tanda en celda fijada y oculta selector si solo hay una tanda o vista solo lectura', () => {
    const el: HTMLElement = fixture.nativeElement;

    // Celda fijada: muestra las tandas pero todas deshabilitadas
    component.celda = { ...component.celda!, fijada: true };
    fixture.detectChanges();
    const botonesFijada = el.querySelectorAll('.cm-tanda-btn') as NodeListOf<HTMLButtonElement>;
    expect(botonesFijada.length).toBe(2);
    expect(botonesFijada[1].disabled).toBeTrue();

    // Solo 1 tanda: muestra badge en header pero no bloque selector redundante
    component.celda = {
      codigo: 'ADM_1',
      previsto: 'ADM_1',
      servicioEjecutorId: 'srv-1',
      breakTandaOrden: 1,
      breakInicio: '12:00',
      breakFin: '13:00',
    };
    component.resumenTandasBreakDia = null;
    fixture.detectChanges();
    expect(el.querySelector('.cm-tag.tag-break')).not.toBeNull();
    expect(el.querySelector('.cm-break-section')).toBeNull();

    // Modo colaborador / Portal: oculta selector interactivo
    component.celda = {
      codigo: 'ADM_B',
      previsto: 'ADM_B',
      servicioEjecutorId: 'srv-1',
      breakTandaOrden: 1,
      breakInicio: '12:00',
      breakFin: '13:00',
    };
    component.esColaborador = true;
    fixture.detectChanges();
    expect(el.querySelector('.cm-break-section')).toBeNull();
  });
});
