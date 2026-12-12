import { notFound, redirect } from "next/navigation";
import { obtenerUsuarioSesion } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { generarEquiposPartido } from "../../generarActions";
import {
  apuntarInvitadoExistente,
  crearInvitado,
  quitarInvitado,
  cambiarEsPorteroInvitado,
} from "../../invitadosActions";
import { establecerColorEquipo } from "../../coloresActions";
import { crearGrupo, eliminarGrupo } from "../../gruposActions";
import { AccionBoton } from "@/components/AccionBoton";
import { SelectorColor } from "@/components/SelectorColor";
import { ListaAnimada, ItemAnimado } from "@/components/ListaAnimada";
import styles from "../page.module.css";

export const instant = false;

const FORMATOS: Record<string, string> = {
  TRIANGULAR: "Triangular (3 equipos)",
  DOS_EQUIPOS: "2 equipos",
  FUTBOL_11: "Fútbol 11 (2 equipos de 11)",
};

function formatearFecha(fecha: Date) {
  return new Intl.DateTimeFormat("es-ES", {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Madrid",
  }).format(fecha);
}

export default async function EquiposPartido({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const usuario = await obtenerUsuarioSesion();
  if (!usuario) {
    redirect("/");
  }

  const partido = await prisma.partido.findUnique({
    where: { id },
    include: {
      asistencias: {
        include: { usuario: { select: { id: true, nombreUsuario: true } } },
      },
      invitados: {
        orderBy: { creadoEn: "asc" },
        include: { invitado: { select: { id: true, nombre: true } } },
      },
      grupos: {
        orderBy: { creadoEn: "asc" },
        include: {
          miembros: {
            include: {
              usuario: { select: { id: true, nombreUsuario: true } },
              invitado: { select: { id: true, nombre: true } },
            },
          },
        },
      },
      generacion: {
        include: {
          asignaciones: {
            include: {
              usuario: {
                select: {
                  id: true,
                  nombreUsuario: true,
                  valoracionesRecibidas: { select: { estrellas: true } },
                },
              },
              invitado: { select: { id: true, nombre: true } },
            },
          },
        },
      },
      coloresEquipo: true,
    },
  });

  if (!partido) {
    notFound();
  }

  // Invitados de la peña que todavía no están en este partido, para
  // poder reutilizarlos (y que sus goles se sigan sumando a la misma
  // persona) en vez de crear uno nuevo con el mismo nombre.
  const idsInvitadosEnPartido = new Set(partido.invitados.map((i) => i.invitadoId));
  const invitadosParaReutilizar =
    usuario.rol === "ADMIN"
      ? (await prisma.invitado.findMany({ orderBy: { nombre: "asc" }, select: { id: true, nombre: true } })).filter(
          (i) => !idsInvitadosEnPartido.has(i.id),
        )
      : [];

  const puedeGenerar = usuario.rol === "ADMIN" || partido.encargadoId === usuario.id;
  const generacion = partido.generacion;

  // El formato ya no se adivina solo (22 apuntados podían ser un
  // triangular o un fútbol 11): lo elige quien genera. Esto solo
  // precarga una sugerencia razonable según cuántos hay apuntados.
  const totalApuntados =
    partido.asistencias.filter((a) => !a.cancelado).length + partido.invitados.length;
  const formatoSugerido = totalApuntados >= 21 ? "TRIANGULAR" : "DOS_EQUIPOS";

  const ultimoCambioAsistencia = partido.asistencias.reduce<Date | null>((max, a) => {
    const cambio = a.canceladoEn ?? a.apuntadoEn;
    return !max || cambio > max ? cambio : max;
  }, null);
  const hayCambiosTrasGenerar =
    generacion && ultimoCambioAsistencia && ultimoCambioAsistencia > generacion.generadoEn;

  const numEquipos = generacion?.formato === "TRIANGULAR" ? 3 : 2;
  const equipos = generacion
    ? Array.from({ length: numEquipos }, (_, i) =>
        generacion.asignaciones.filter((a) => a.equipo === i + 1),
      )
    : [];
  const listaEspera = generacion?.asignaciones.filter((a) => a.equipo === 0) ?? [];

  const COLORES_POR_DEFECTO: Record<number, string> = { 1: "#000000", 2: "#ffffff", 3: "#757575" };
  const coloresPorEquipo = new Map(partido.coloresEquipo.map((c) => [c.equipo, c.color]));
  function colorDe(n: number) {
    return coloresPorEquipo.get(n) ?? COLORES_POR_DEFECTO[n];
  }

  function nombreAsignacion(a: (typeof equipos)[number][number]) {
    return a.usuario ? a.usuario.nombreUsuario : `${a.invitado!.nombre} (invitado)`;
  }

  // Las estrellas de un invitado son propias de cada partido (ver
  // AsistenciaInvitado), no del Invitado permanente: hace falta este
  // mapa para encontrarlas a partir de una asignación de equipo.
  const estrellasInvitadoEnPartido = new Map(partido.invitados.map((i) => [i.invitadoId, i.estrellas]));

  // Media de estrellas: para un jugador registrado, la media de sus
  // valoraciones recibidas (como en /jugadores); para un invitado, la
  // única estrella que le puso quien lo apuntó a este partido. null si
  // el jugador todavía no tiene ninguna valoración.
  function mediaDe(a: (typeof equipos)[number][number]): number | null {
    if (a.usuario) {
      const valoraciones = a.usuario.valoracionesRecibidas;
      if (valoraciones.length === 0) return null;
      return valoraciones.reduce((s, v) => s + v.estrellas, 0) / valoraciones.length;
    }
    return estrellasInvitadoEnPartido.get(a.invitado!.id) ?? null;
  }

  // Media del equipo en conjunto (media de las medias de quienes
  // tienen alguna valoración), para que se vea de un vistazo que los
  // equipos han quedado equilibrados. null si nadie del equipo tiene
  // todavía ninguna valoración.
  function mediaEquipoDe(equipo: (typeof equipos)[number]): number | null {
    const medias = equipo.map(mediaDe).filter((m): m is number => m !== null);
    if (medias.length === 0) return null;
    return medias.reduce((s, m) => s + m, 0) / medias.length;
  }

  function esPorteroDe(a: (typeof equipos)[number][number]) {
    return a.esPortero;
  }

  const miId = usuario.id;
  function esYo(a: (typeof equipos)[number][number]) {
    return a.usuario?.id === miId;
  }

  const equiposSinPortero = equipos
    .map((equipo, i) => (equipo.length > 0 && !equipo.some(esPorteroDe) ? i + 1 : null))
    .filter((n): n is number => n !== null);

  return (
    <>
      {generacion ? (
        <section>
          <h2 className={styles.subtitulo}>Equipos</h2>
          <p className={styles.meta}>
            Formato: {FORMATOS[generacion.formato]} · generado el {formatearFecha(generacion.generadoEn)}
          </p>
          <div className={styles.equipos}>
            {equipos.map((equipo, i) => {
              const mediaEquipo = mediaEquipoDe(equipo);
              return (
              <div key={i} className={styles.equipo}>
                <div className={styles.equipoCabecera}>
                  <h3 className={styles.equipoTitulo}>Equipo {i + 1}</h3>
                  {puedeGenerar ? (
                    <SelectorColor
                      accion={establecerColorEquipo}
                      partidoId={partido.id}
                      equipo={i + 1}
                      colorInicial={colorDe(i + 1)}
                      className={styles.colorInput}
                    />
                  ) : (
                    <span
                      className={styles.colorSwatch}
                      style={{ backgroundColor: colorDe(i + 1) }}
                      title={`Color del equipo ${i + 1}`}
                    />
                  )}
                </div>
                {mediaEquipo !== null && (
                  <p className={styles.meta}>Media del equipo: {mediaEquipo.toFixed(1)} ★</p>
                )}
                {equiposSinPortero.includes(i + 1) && (
                  <p className={styles.aviso}>Este equipo se ha quedado sin portero.</p>
                )}
                <ListaAnimada className={styles.lista}>
                  {equipo.map((a, indice) => {
                    const media = mediaDe(a);
                    return (
                      <ItemAnimado
                        key={a.id}
                        indice={indice}
                        className={esYo(a) ? styles.filaYo : undefined}
                      >
                        {nombreAsignacion(a)}
                        {esYo(a) && " (tú)"}
                        {media !== null && ` · ${media.toFixed(1)} ★`}
                        {esPorteroDe(a) && " · 🧤 Portero"}
                      </ItemAnimado>
                    );
                  })}
                </ListaAnimada>
              </div>
              );
            })}
          </div>
          {listaEspera.length > 0 && (
            <div className={styles.equipo}>
              <h3 className={styles.equipoTitulo}>Lista de espera</h3>
              <ListaAnimada className={styles.lista}>
                {listaEspera.map((a, indice) => {
                  const media = mediaDe(a);
                  return (
                    <ItemAnimado
                      key={a.id}
                      indice={indice}
                      className={esYo(a) ? styles.filaYo : undefined}
                    >
                      {nombreAsignacion(a)}
                      {esYo(a) && " (tú)"}
                      {media !== null && ` · ${media.toFixed(1)} ★`}
                      {esPorteroDe(a) && " · 🧤 Portero"}
                    </ItemAnimado>
                  );
                })}
              </ListaAnimada>
            </div>
          )}
        </section>
      ) : (
        !puedeGenerar && <p className={styles.meta}>Todavía no se han generado los equipos.</p>
      )}

      {puedeGenerar && (
        <section>
          <h2 className={styles.subtitulo}>Grupos</h2>
          <p className={styles.meta}>
            Jugadores que quieren coincidir en el mismo equipo (p. ej. un grupo de
            amigos). Al generar se intentan mantener juntos; si un grupo no cabe
            entero en ningún equipo, se deshace y se avisa.
          </p>
          {partido.grupos.length > 0 && (
            <ul className={styles.lista}>
              {partido.grupos.map((g) => (
                <li key={g.id} className={styles.pagoFila}>
                  <span>
                    {g.miembros
                      .map((m) => m.usuario?.nombreUsuario ?? `${m.invitado?.nombre} (invitado)`)
                      .join(", ")}
                  </span>
                  <AccionBoton
                    accion={eliminarGrupo}
                    campos={{ partidoId: partido.id, grupoId: g.id }}
                    className={styles.pagoBotonSecundario}
                  >
                    Quitar grupo
                  </AccionBoton>
                </li>
              ))}
            </ul>
          )}
          <form action={crearGrupo} className={styles.resultadoForm}>
            <input type="hidden" name="partidoId" value={partido.id} />
            <fieldset className={styles.gruposFieldset}>
              {partido.asistencias
                .filter((a) => !a.cancelado)
                .map((a) => (
                  <label key={a.usuarioId} className={styles.checkboxPortero}>
                    <input type="checkbox" name="miembros" value={`usuario:${a.usuarioId}`} />
                    {a.usuario.nombreUsuario}
                  </label>
                ))}
              {partido.invitados.map((i) => (
                <label key={i.invitadoId} className={styles.checkboxPortero}>
                  <input type="checkbox" name="miembros" value={`invitado:${i.invitadoId}`} />
                  {i.invitado.nombre} (invitado)
                </label>
              ))}
            </fieldset>
            <button type="submit" className={styles.generar}>
              Crear grupo
            </button>
          </form>
        </section>
      )}

      {puedeGenerar && (
        <section>
          <h2 className={styles.subtitulo}>Generar equipos</h2>
          {hayCambiosTrasGenerar && (
            <p className={styles.aviso}>
              Los apuntados han cambiado desde que se generaron los equipos. Puedes regenerarlos.
            </p>
          )}
          <form action={generarEquiposPartido} className={styles.resultadoForm}>
            <input type="hidden" name="partidoId" value={partido.id} />
            <select name="formato" defaultValue={formatoSugerido} required>
              <option value="TRIANGULAR">{FORMATOS.TRIANGULAR}</option>
              <option value="DOS_EQUIPOS">{FORMATOS.DOS_EQUIPOS}</option>
              <option value="FUTBOL_11">{FORMATOS.FUTBOL_11}</option>
            </select>
            <button type="submit" className={styles.generar}>
              {generacion ? "Regenerar equipos" : "Generar equipos"}
            </button>
          </form>
        </section>
      )}

      {usuario.rol === "ADMIN" && (
        <section>
          <h2 className={styles.subtitulo}>Invitados</h2>
          <p className={styles.meta}>
            Jugadores sin cuenta en la app. Su valoración para este partido la pones
            tú. Si ya jugó otro partido antes, apúntalo como invitado existente en
            vez de crearlo de nuevo: así sus goles y estadísticas siguen siendo de la
            misma persona.
          </p>
          {partido.invitados.length > 0 && (
            <ul className={styles.lista}>
              {partido.invitados.map((i) => (
                <li key={i.invitadoId} className={styles.pagoFila}>
                  <span>
                    {i.invitado.nombre} · {i.estrellas} ★{i.esPortero && " · 🧤 Portero"}
                  </span>
                  <AccionBoton
                    accion={cambiarEsPorteroInvitado}
                    campos={{ partidoId: partido.id, invitadoId: i.invitadoId }}
                    className={styles.pagoBotonSecundario}
                  >
                    {i.esPortero ? "Quitar portero" : "Marcar portero"}
                  </AccionBoton>
                  <AccionBoton
                    accion={quitarInvitado}
                    campos={{ partidoId: partido.id, invitadoId: i.invitadoId }}
                    className={styles.pagoBotonSecundario}
                  >
                    Quitar
                  </AccionBoton>
                </li>
              ))}
            </ul>
          )}

          <h3 className={styles.equipoTitulo}>Invitado nuevo</h3>
          <form action={crearInvitado} className={styles.resultadoForm}>
            <input
              type="text"
              name="nombre"
              placeholder="Nombre del invitado"
              required
              className={styles.invitadoInput}
            />
            <input type="hidden" name="partidoId" value={partido.id} />
            <select name="estrellas" defaultValue="3" required>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} ★
                </option>
              ))}
            </select>
            <label className={styles.checkboxPortero}>
              <input type="checkbox" name="esPortero" />
              Portero
            </label>
            <button type="submit" className={styles.generar}>
              Añadir invitado
            </button>
          </form>

          {invitadosParaReutilizar.length > 0 && (
            <>
              <h3 className={styles.equipoTitulo}>Invitado que ya jugó otro partido</h3>
              <form action={apuntarInvitadoExistente} className={styles.resultadoForm}>
                <input type="hidden" name="partidoId" value={partido.id} />
                <select name="invitadoId" defaultValue="" required>
                  <option value="" disabled>
                    Elige un invitado
                  </option>
                  {invitadosParaReutilizar.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.nombre}
                    </option>
                  ))}
                </select>
                <select name="estrellas" defaultValue="3" required>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} ★
                    </option>
                  ))}
                </select>
                <label className={styles.checkboxPortero}>
                  <input type="checkbox" name="esPortero" />
                  Portero
                </label>
                <button type="submit" className={styles.generar}>
                  Apuntar
                </button>
              </form>
            </>
          )}
        </section>
      )}
    </>
  );
}
