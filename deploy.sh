#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════
#  Despliegue de VetClinic en un servidor (pruebas o producción).
#  Un solo comando: actualiza el código, instala dependencias si cambiaron,
#  pasa las migraciones NUEVAS a todas las clínicas, reinicia la API y la verifica.
#  Si cambió el código de wa-gateway o wa-meta, reinicia también esos procesos (solo si están corriendo).
#
#  Uso (en el servidor, desde la carpeta del repo):
#    bash deploy.sh                    → despliega lo que haya en origin/<rama actual>
#    bash deploy.sh --simulacro        → solo muestra qué haría (commits y migraciones); no cambia nada
#    bash deploy.sh --solo test        → las migraciones solo en esas clínicas (separadas por coma)
#    bash deploy.sh --excepto nahumvet → las migraciones en todas MENOS esas clínicas
#    bash deploy.sh -y                 → sin pedir confirmación
#    bash deploy.sh --desde ORIG_HEAD  → no baja nada: migra lo nuevo entre ese commit y el actual
#                                        (útil si ya hiciste "git pull" a mano)
#    bash deploy.sh --migrar "v31 v32" → (re)pasa esas migraciones (p. ej. si una falló) y reinicia
#
#  Qué migraciones pasa: las que LLEGAN NUEVAS en la actualización (archivos agregados en
#  backend/sql/migraciones). Una migración ya existente que solo se modificó NO se vuelve a pasar
#  (se avisa): por ejemplo la v24 regenera permisos y re-ejecutarla podría pisar roles editados.
#  Las migraciones se pueden ejecutar varias veces sin romper nada.
#
#  Variables opcionales: PM2_APP (por defecto vetclinic-api), PUERTO (por defecto el PORT de backend/.env o 4000).
# ══════════════════════════════════════════════════════════════════
set -euo pipefail

# ── Opciones ──────────────────────────────────────────────────────
SIMULACRO=0; SI=0; SOLO=""; EXCEPTO=""; DESDE=""; MIGRAR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --simulacro) SIMULACRO=1 ;;
    -y|--si)     SI=1 ;;
    --solo)      SOLO="${2:-}"; shift ;;
    --solo=*)    SOLO="${1#--solo=}" ;;
    --excepto)   EXCEPTO="${2:-}"; shift ;;
    --excepto=*) EXCEPTO="${1#--excepto=}" ;;
    --desde)     DESDE="${2:-}"; shift ;;
    --desde=*)   DESDE="${1#--desde=}" ;;
    --migrar)    MIGRAR="${2:-}"; shift ;;
    --migrar=*)  MIGRAR="${1#--migrar=}" ;;
    -h|--help)   sed -n '2,26p' "$0"; exit 0 ;;
    *) echo "Opción desconocida: $1 (usa --help)"; exit 2 ;;
  esac
  shift
done

# El repo es la carpeta del script; si el script es una copia suelta (p. ej. en /tmp la primera vez),
# el repo es la carpeta actual.
if git -C "$(dirname "$0")" rev-parse --show-toplevel >/dev/null 2>&1; then
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
elif git rev-parse --show-toplevel >/dev/null 2>&1; then
  cd "$(git rev-parse --show-toplevel)"
else
  echo "Corre el script desde la carpeta del repo (p. ej. cd /var/www/app_veterinaria)."; exit 2
fi
PM2_APP="${PM2_APP:-vetclinic-api}"
if [ -z "${PUERTO:-}" ]; then
  PUERTO="$(grep -E '^PORT=' backend/.env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '\r" ' || true)"
  PUERTO="${PUERTO:-4000}"
fi

azul()  { printf '\n\033[1;34m▶ %s\033[0m\n' "$*"; }
ok()    { printf '\033[32m✔ %s\033[0m\n' "$*"; }
aviso() { printf '\033[33m⚠ %s\033[0m\n' "$*"; }
error() { printf '\033[31m✘ %s\033[0m\n' "$*" >&2; }

RAMA="$(git rev-parse --abbrev-ref HEAD)"
ANTES="$(git rev-parse HEAD)"

# ── 1. Qué hay de nuevo ───────────────────────────────────────────
if [ -n "$DESDE" ]; then
  BASE="$(git rev-parse --verify "$DESDE^{commit}")" || { error "No existe el commit \"$DESDE\"."; exit 2; }
  DESTINO="$ANTES"
  azul "Sin bajar código: comparo $(git rev-parse --short "$BASE") → $(git rev-parse --short HEAD) ($RAMA)"
else
  azul "Buscando cambios en origin/$RAMA…"
  git fetch --quiet origin "$RAMA"
  BASE="$ANTES"
  DESTINO="$(git rev-parse "origin/$RAMA")"
fi

if [ "$BASE" = "$DESTINO" ] && [ -z "$MIGRAR" ]; then
  ok "Ya está al día ($(git rev-parse --short HEAD)). Nada que desplegar."
  exit 0
fi

if [ "$BASE" != "$DESTINO" ]; then
  if ! git merge-base --is-ancestor "$BASE" "$DESTINO"; then
    error "La rama del servidor tiene commits que no están en origin/$RAMA. Revísalo a mano (git log origin/$RAMA..HEAD)."
    exit 1
  fi
  echo "Commits nuevos:"
  git log --oneline --no-decorate "$BASE..$DESTINO" | sed 's/^/   /'
fi

# Migraciones nuevas (agregadas) en orden de versión; o las pedidas con --migrar
if [ -n "$MIGRAR" ]; then
  MIGS="$(echo "$MIGRAR" | tr ',' ' ' | xargs)"
else
  MIGS="$(git diff --name-only --diff-filter=A "$BASE" "$DESTINO" -- backend/sql/migraciones \
          | grep -E '\.sql$' | xargs -r -n1 basename | sed -E 's/^(v[0-9]+).*/\1/' | sort -V -u | xargs || true)"
  MODIF="$(git diff --name-only --diff-filter=M "$BASE" "$DESTINO" -- backend/sql/migraciones | grep -E '\.sql$' || true)"
fi
DEPS="$(git diff --name-only "$BASE" "$DESTINO" -- backend/package.json backend/package-lock.json || true)"

echo
if [ -n "$MIGS" ]; then echo "Migraciones a pasar: $MIGS${SOLO:+   (solo en: $SOLO)}${EXCEPTO:+   (excepto: $EXCEPTO)}"; else echo "Migraciones a pasar: ninguna"; fi
if [ -n "${MODIF:-}" ]; then
  aviso "Migraciones ya existentes que cambiaron (NO se vuelven a pasar):"
  echo "$MODIF" | sed 's/^/     /'
fi
WA_CAMBIOS="$(git diff --name-only "$BASE" "$DESTINO" -- wa-gateway wa-meta || true)"
[ -n "$DEPS" ] && echo "Dependencias: cambiaron, se instalarán (npm ci)"
echo "Luego: pm2 restart $PM2_APP y verificación en http://localhost:$PUERTO/health"

# Cambios locales en archivos del repo (salvo los logs): no los piso
LOCALES="$(git status --porcelain --untracked-files=no | grep -vE ' backend/logs/[^/]+\.log$' || true)"
if [ -n "$LOCALES" ] && [ -z "$DESDE" ]; then
  error "El servidor tiene archivos del repo modificados a mano; no sigo para no perderlos:"
  echo "$LOCALES" | sed 's/^/     /' >&2
  echo "   Guárdalos (git stash) o descártalos (git checkout -- <archivo>) y vuelve a correr." >&2
  exit 1
fi

if [ "$SIMULACRO" = 1 ]; then
  if [ -n "$MIGS" ]; then
    azul "Simulacro de migraciones (no cambia nada; usa los archivos que ya hay en el servidor)"
    if [ -z "$DESDE" ] && [ -z "$MIGRAR" ]; then
      aviso "Las migraciones nuevas aún no están en el servidor: el simulacro real se ve después de actualizar."
    else
      (cd backend && node scripts/migrar-clinicas.js $MIGS ${SOLO:+--solo "$SOLO"} ${EXCEPTO:+--excepto "$EXCEPTO"}) || true
    fi
  fi
  ok "Simulacro terminado: no se cambió nada."
  exit 0
fi

if [ "$SI" != 1 ]; then
  printf '\n¿Desplegar? [s/N] '
  read -r R
  case "$R" in s|S|si|SI|sí|Sí) ;; *) echo "Cancelado."; exit 0 ;; esac
fi

# ── 2. Código (respaldando los logs) ──────────────────────────────
RESPALDO="/tmp/vetclinic-logs-$(date +%Y%m%d-%H%M%S)"
if [ "$BASE" != "$DESTINO" ] && [ -z "$DESDE" ]; then
  azul "Actualizando código"
  mkdir -p "$RESPALDO"
  cp -p backend/logs/*.log "$RESPALDO"/ 2>/dev/null || true
  git checkout -- backend/logs 2>/dev/null || true          # logs que git aún sigue (solo la primera vez)
  git merge --ff-only --quiet "$DESTINO"
  # Si el commit dejó de seguir los logs, git los borró: se devuelven
  mkdir -p backend/logs
  for f in "$RESPALDO"/*.log; do
    [ -e "$f" ] || continue
    [ -e "backend/logs/$(basename "$f")" ] || cp -p "$f" backend/logs/
  done
  ok "Código en $(git rev-parse --short HEAD) (respaldo de logs en $RESPALDO)"
fi

# ── 3. Dependencias ───────────────────────────────────────────────
if [ -n "$DEPS" ]; then
  azul "Instalando dependencias del backend"
  (cd backend && npm ci --omit=dev --no-audit --no-fund)
  ok "Dependencias instaladas"
fi

# ── 4. Migraciones ────────────────────────────────────────────────
if [ -n "$MIGS" ]; then
  azul "Migrando clínicas: $MIGS"
  if ! (cd backend && node scripts/migrar-clinicas.js $MIGS --ejecutar ${SOLO:+--solo "$SOLO"} ${EXCEPTO:+--excepto "$EXCEPTO"}); then
    error "Alguna clínica falló al migrar (ver arriba). La API NO se reinició: sigue corriendo la versión anterior."
    echo "   Corrige y repite solo las migraciones:  bash deploy.sh --migrar \"$MIGS\"${SOLO:+ --solo $SOLO}${EXCEPTO:+ --excepto $EXCEPTO}" >&2
    echo "   Para volver el código atrás:            git reset --hard $(git rev-parse --short "$ANTES")" >&2
    exit 1
  fi
  ok "Migraciones aplicadas"
fi

# Procesos de WhatsApp cuyo código cambió: se reinician solo los que ya están corriendo
# (se reconocen por su carpeta, no por el nombre que tengan en pm2)
reiniciar_whatsapp() {
  [ -n "$WA_CAMBIOS" ] || return 0
  azul "Reiniciando los procesos de WhatsApp"
  local lista id nombre
  lista="$(pm2 jlist 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      const cambios = process.argv[1].split("\n");
      const dirs = ["wa-gateway", "wa-meta"].filter(d => cambios.some(c => c.startsWith(d + "/")));
      const real = r => { try { return require("fs").realpathSync(r); } catch { return r; } };   // por si hay enlaces simbólicos
      const repo = real(process.argv[2]);
      let procs = []; try { procs = JSON.parse(s.slice(s.indexOf("[{"))); } catch {}
      for (const p of procs) {
        const ruta = real((p.pm2_env && p.pm2_env.pm_exec_path) || "");
        if (p.pm2_env && p.pm2_env.status === "online" && dirs.some(d => ruta.startsWith(repo + "/" + d + "/")))
          console.log(p.pm_id + " " + p.name);
      }
    });' "$WA_CAMBIOS" "$(pwd -P)" || true)"
  if [ -z "$lista" ]; then
    aviso "Cambió código de WhatsApp, pero no hay procesos suyos corriendo en esta carpeta. Si existen, reinícialos a mano (pm2 list)."
    return 0
  fi
  while read -r id nombre; do
    if pm2 restart "$id" >/dev/null </dev/null; then ok "$nombre reiniciado"; else aviso "No se pudo reiniciar $nombre: hazlo a mano (pm2 restart $id)"; fi
  done <<< "$lista"
}

# ── 5. Reinicio y verificación ────────────────────────────────────
azul "Reiniciando $PM2_APP"
pm2 restart "$PM2_APP" --update-env >/dev/null
for i in $(seq 1 30); do
  if curl -fsS "http://localhost:$PUERTO/health" >/dev/null 2>&1; then
    ok "La API responde en el puerto $PUERTO"
    reiniciar_whatsapp
    echo
    ok "Despliegue terminado: $(git rev-parse --short "$ANTES") → $(git rev-parse --short HEAD)"
    exit 0
  fi
  sleep 1
done
error "La API no respondió en 30 s. Últimas líneas del log:"
pm2 logs "$PM2_APP" --lines 40 --nostream || true
echo "   Para volver el código atrás: git reset --hard $(git rev-parse --short "$ANTES") && pm2 restart $PM2_APP" >&2
exit 1
