#!/bin/bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.deploy}"

# Cargar variables de entorno desde un archivo .env si existe
if [ -f "$ENV_FILE" ]; then
  echo "Cargando variables de entorno desde $ENV_FILE"
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

# Verificar si las herramientas necesarias están instaladas
command -v git >/dev/null 2>&1 || { echo >&2 "git no está instalado. Abortando."; exit 1; }
command -v docker >/dev/null 2>&1 || { echo >&2 "docker no está instalado. Abortando."; exit 1; }

# Verificar variables obligatorias (definir en el entorno o en el archivo .env)
for VAR in VPS_HOST VPS_USER GITHUB_TOKEN GITHUB_USR; do
  if [ -z "${!VAR:-}" ]; then
    echo >&2 "La variable ${VAR} no está definida (exporta en el shell o agrégala a .env). Abortando."
    exit 1
  fi
done

# Configuraciones generales
LOCAL_REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" # Directorio de este script (raíz del MCP server)
DOCKER_IMAGE="ghcr.io/fixo33/mcp-server-aurafact" # Imagen SIEMPRE fully-qualified en GHCR (minúsculas)
CONTAINER_NAME="mcp-server-aurafact" # Nombre del contenedor Docker en el VPS
DOCKER_PORT="8080" # Puerto del host (el TLS lo termina el reverse proxy)
VPS_SSH_KEY="${VPS_SSH_KEY:-$HOME/.ssh/id_rsa}"

# Configuraciones específicas de entornos
ENVIRONMENT="produccion"

COMMIT_TAG="$(git -C "$LOCAL_REPO_DIR" rev-parse --short HEAD)"
IMAGE_WITH_COMMIT="${DOCKER_IMAGE}:${COMMIT_TAG}"

# Variables de entorno del contenedor (defaults según mcp-server-aurafact/README.md)
ENV_VARS=(
  "NODE_ENV=${NODE_ENV:-production}"
  "PORT=${PORT:-8080}"
  "AURAFACT_API_URL=${AURAFACT_API_URL:-https://api.aurafact.com}"
  "JWKS_URL=${JWKS_URL:-https://api.aurafact.com/.well-known/jwks.json}"
  "MCP_RESOURCE_URL=${MCP_RESOURCE_URL:-https://mcp.aurafact.com}"
  "MCP_ISSUER=${MCP_ISSUER:-https://api.aurafact.com}"
  "MCP_AUDIENCES=${MCP_AUDIENCES:-https://mcp.aurafact.com,https://api.aurafact.com}"
  "LOG_LEVEL=${LOG_LEVEL:-info}"
  "SENTRY_DSN=${SENTRY_DSN:-}"
)

# Argumentos -e para docker run (se expanden localmente dentro del heredoc)
DOCKER_ENV_ARGS="$(printf -- '-e "%s" ' "${ENV_VARS[@]}")"

# Función para desplegar la aplicación
deploy_app() {
  echo "=== Desplegando mcp-server-aurafact en el entorno $ENVIRONMENT ==="

  # Navegar al directorio del repositorio local
  cd "$LOCAL_REPO_DIR"

  echo "=== Construyendo imagen (tag: ${COMMIT_TAG}) ==="

  # Construir la imagen Docker (con tag latest + tag de commit)
  docker build -f Dockerfile -t "$DOCKER_IMAGE" -t "$IMAGE_WITH_COMMIT" .

  # Iniciar sesión en GitHub Container Registry y publicar AMBOS tags fully-qualified
  echo "=== Publicando imagen en GHCR ==="
  echo "$GITHUB_TOKEN" | docker login ghcr.io -u "$GITHUB_USR" --password-stdin
  docker push "$DOCKER_IMAGE"
  docker push "$IMAGE_WITH_COMMIT"

  # Conectarse al VPS y desplegar la aplicación.
  # El heredoc NO está entrecomillado a propósito: todas las variables usadas
  # ($CONTAINER_NAME, $DOCKER_IMAGE, $DOCKER_ENV_ARGS, etc.) están definidas arriba,
  # así que se expanden LOCALMENTE y llegan valores concretos al VPS
  # (corrige el bug del script original, donde $CONTAINER_NAME se expandía a vacío).
  echo "=== Actualizando aplicación en el VPS ==="
  ssh -i "$VPS_SSH_KEY" "$VPS_USER@$VPS_HOST" bash -s <<EOF
    echo "=== Actualizando ${CONTAINER_NAME} en el VPS ==="
    echo "${GITHUB_TOKEN}" | docker login ghcr.io -u "${GITHUB_USR}" --password-stdin
    docker pull "${DOCKER_IMAGE}"
    docker pull "${IMAGE_WITH_COMMIT}"
    docker stop "${CONTAINER_NAME}" || true
    docker rm "${CONTAINER_NAME}" || true
    docker run -d \\
      --name "${CONTAINER_NAME}" \\
      --restart unless-stopped \\
      -p 127.0.0.1:${DOCKER_PORT}:8080 \\
      --network aurafact-net \\
      ${DOCKER_ENV_ARGS} \\
      "${IMAGE_WITH_COMMIT}"
EOF

  # Post-deploy: health checks (primero directo al contenedor, luego por el dominio público)
  echo "=== Verificación post-despliegue ==="
  ssh -i "$VPS_SSH_KEY" "$VPS_USER@$VPS_HOST" \
    "curl -fsS --retry 5 --retry-delay 3 --retry-connrefused http://127.0.0.1:${DOCKER_PORT}/healthz"
  curl -fsS --retry 5 --retry-delay 3 https://mcp.aurafact.com/healthz
  curl -fsS --retry 5 --retry-delay 3 https://mcp.aurafact.com/readyz

  # Limpieza de imágenes huérfanas en el VPS
  ssh -i "$VPS_SSH_KEY" "$VPS_USER@$VPS_HOST" "docker image prune -f"

  echo "=== Despliegue completado correctamente ==="
  echo "Recuerda: el reverse proxy de mcp.aurafact.com debe enviar 'X-Accel-Buffering: no' y usar timeouts largos de lectura/escritura para el stream SSE de GET /mcp."
}

# Ejecutar la función de despliegue
deploy_app

# ==============================================================================
# CHECKLIST DE PUBLICACIÓN (después del deploy)
# ==============================================================================
#
# 1) Registro MCP oficial (registry.modelcontextprotocol.io):
#    - El archivo server.json en la raíz ya declara el servidor remoto
#      (https://mcp.aurafact.com/mcp) con el nombre io.github.fixo33/mcp-server-aurafact.
#    - Autenticarse y publicar:
#        npx mcp-publisher@latest login github
#        npx mcp-publisher@latest publish
#    - El namespace io.github.fixo33 se verifica con el repositorio de GitHub.
#      Si más adelante se usa un namespace de dominio propio (ej. com.aurafact),
#      hay que verificar el dominio por DNS y actualizar el "name" de server.json.
#
# 2) Portal de plugins de OpenAI (https://platform.openai.com/plugins) o
#    dashboard de apps (https://platform.openai.com/apps-manage — flujo por
#    formularios, sin ZIP; mismos datos que chatgpt/plugin.json):
#    - Comprimir el contenido de mcp-server-aurafact/chatgpt/ (plugin.json + mcp.json)
#      en la raíz del ZIP y subirlo con "Upload new or existing plugin".
#    - Resolver los findings automáticos de Metadata & Skills y del escaneo de tools.
#    - Conectar el servidor en la pestaña MCPs (Connect) y autorizar con la cuenta
#      de prueba; completar el challenge de dominio cuando lo pida el portal.
#    - Completar Review information → Review details (credenciales del revisor,
#      NUNCA dentro del ZIP) y enviar a review.
#    - Ver los PLACEHOLDERS pendientes en mcp-server-aurafact/chatgpt/README.md
#      (video walkthrough, URLs de privacidad/términos, íconos, categoría).
#
# 3) Challenge de dominio:
#    - Publicar el token que muestra el portal como TEXTO PLANO en:
#        https://mcp.aurafact.com/.well-known/openai-apps-challenge
#      (solo el token exacto, sin JSON ni comillas; rutas ignoradas).
#
# 4) Cuenta de prueba para revisores:
#    - Crear una cuenta Aurafact dedicada con datos de muestra (clientes, productos,
#      comprobantes) que funcione sin MFA ni códigos por email/SMS.
#    - Registrarla en el portal en "Review information → Review details".
#
# ==============================================================================
