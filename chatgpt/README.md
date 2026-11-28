# Paquete de sumisión a ChatGPT (`chatgpt/`)

Este directorio contiene los dos manifiestos que se empaquetan como ZIP para subir el
plugin de Aurafact al portal de plugins de OpenAI (<https://platform.openai.com/plugins>),
en el formato **Agent Plugins** portable descrito en
<https://developers.openai.com/plugins/build/plugins> y
<https://developers.openai.com/plugins/deploy/submission>.

```
chatgpt/
├── plugin.json   # Metadatos del plugin (listing, review info, publicación)
├── mcp.json      # Declaración del servidor MCP remoto y su autenticación OAuth
├── assets/
│   └── icon.png  # Ícono principal (logo de la app, 500×500 PNG)
└── README.md     # Este archivo (documentación; no forma parte del ZIP requerido)
```

Para sumitir hay **dos entradas equivalentes** que convergen en la misma revisión de OpenAI:

1. **Portal de plugins (ZIP, formato Agent Plugins)**: comprime el contenido de esta carpeta
   (con `plugin.json` en la raíz del ZIP) y súbelo en **Plugins → Upload new or existing plugin**
   (<https://platform.openai.com/plugins>). Luego conecta el servidor MCP en la pestaña **MCPs**.
2. **Dashboard de apps (formularios)**: en <https://platform.openai.com/apps-manage>, verifica tu
   identidad (empresa o desarrollador individual) y completa las pestañas App Info (logo, video
   demo, website, support, privacy, ToS), MCP Server (URL + verification token), Testing (≥5 casos
   + negativos), Global (localización/países) y Submit (release notes + compliance checks).
   No pide ZIP: los datos se ingresan en los formularios y coinciden 1:1 con `plugin.json`/`mcp.json`.

Nota: las **Screenshots** (1–4 capturas de 706×400–860 px, una en retina) solo aplican si la app
tiene *widget visual* dentro del chat (recursos `text/html+skybridge`); Aurafact no tiene widget,
así que no aplica salvo que se agregue uno en el futuro.

---

## `mcp.json`

Declara exactamente un servidor MCP remoto (transporte `streamable-http`) en
`https://mcp.aurafact.com/mcp`.

### Autenticación

La autenticación se declara en `extensions["com.openai"].auth` (pertenece al servidor MCP,
no al extension de `plugin.json`):

```json
"auth": {
  "type": "oauth",
  "client": {
    "mode": "dcr"
  }
}
```

- **`type: "oauth"`** — el servidor exige `Authorization: Bearer <JWT>` (OAuth 2.1 con
  PKCE S256); sin token responde `401` con `WWW-Authenticate`.
- **`client.mode: "dcr"`** — Dynamic Client Registration: ChatGPT llama una sola vez al
  `registration_endpoint` y reutiliza el `client_id` registrado para esa conexión.
  NO se declara `clientId` ni credenciales: el schema **rechaza** `clientSecret`, y el
  paquete debe quedar sin secretos.
- **Discovery**: no se incluye `registrationUrl` porque ChatGPT lo obtiene del documento
  de metadata del Authorization Server:
  1. `GET https://mcp.aurafact.com/.well-known/oauth-protected-resource` (RFC 9728) →
     `authorization_servers: ["https://api.aurafact.com"]`.
  2. `GET https://api.aurafact.com/.well-known/oauth-authorization-server` → publica
     `registration_endpoint`, `authorization_endpoint`, `token_endpoint`,
     `code_challenge_methods_supported: ["S256"]`, etc.

  ⚠️ Esa metadata debe seguir publicando `registration_endpoint` y `S256`, o la conexión
  DCR fallará en el portal.

### Overrides opcionales

Si el discovery no estuviera disponible o quisiera forzarse otro proveedor, el schema
acepta estos campos opcionales dentro de `auth` (todos deben ser URLs HTTPS absolutas,
sin credenciales embebidas):

| Campo                     | Para qué sirve                                            |
|---------------------------|-----------------------------------------------------------|
| `authorizationUrl`        | Endpoint de autorización (ej. `https://api.aurafact.com/oauth/authorize`) |
| `tokenUrl`                | Endpoint de token (ej. `https://api.aurafact.com/oauth/token`) |
| `registrationUrl`         | Endpoint de registro dinámico (ej. `https://api.aurafact.com/oauth/register`) |
| `authorizationServerBase` | Base del Authorization Server a usar en vez del discovery |
| `resource`                | Override del identificador OAuth resource                 |
| `baseScopes`              | Scopes incluidos en cada petición OAuth (ej. `["profile:read", "invoices:write"]`) |

Con los valores actuales no hace falta ninguno: se resuelven por discovery a partir de
`MCP_ISSUER=https://api.aurafact.com`.

### Secretos

- **Nunca** incluir `clientSecret` ni tokens en el paquete: el manifiesto lo rechaza y la
  sumisión pública también rechaza headers no vacíos en el servidor.
- El secret solo se ingresa en el portal (**MCPs → Connect → OAuth Client Secret**) cuando
  el cliente es `provided` (`client.mode: "provided"` con `clientId` y
  `tokenEndpointAuthMethod` distinta de `"none"`). Con `dcr` no hay secret que ingresar.
- La autenticación por API key (`auth.type: "api_key"`) existe en el schema pero el portal
  NO soporta flujo de conexión con API key; no usarla para este plugin.

---

## `plugin.json`

Metadatos del plugin en el formato portable (schema
`https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`). Contenido:

- **Identidad raíz**: `name: "aurafact-invoice"`, `version: "0.1.1"`, `description`,
  `author`, `homepage`, `repository`, `keywords`.
- **`extensions.com.openai.interface`**: listing visible en el directorio
  (`displayName: "Aurafact"`, `shortDescription` ≤ 30 caracteres, `longDescription`,
  `developerName`, `category`, `capabilities`, las 4 URLs obligatorias para review de MCP
  y `defaultPrompt`).
- **`extensions.com.openai.review`**: los 5 casos positivos y 3 negativos exigidos para la
  review inicial de un plugin con MCP, el `demo_recording_url` y la declaración de
  `commerce`. Los prompts de prueba están en español (idioma real de los usuarios); las
  descripciones, en inglés (idioma del equipo de review).
- **`extensions.com.openai.publication`**: `release_notes` de la v0.1.1 y traducción al
  español (`es-EC`) del listing; el allowlist de publicación está limitado a Ecuador (`EC`).

Los casos de prueba importados quedan **solo lectura** en el dashboard: para editarlos hay
que modificar este archivo y subir un ZIP nuevo. No incluir `test_credentials` ni
`reviewer_instructions`: el ZIP los rechaza; las credenciales del revisor se ingresan en
**Review information → Review details** del portal.

---

## ⚠️ PLACEHOLDERS pendientes antes de subir el ZIP

| Campo | Valor actual | Pendiente |
|---|---|---|
| `review.demo_recording_url` | `"TODO"` | Grabar y publicar el video walkthrough de los casos de prueba, y poner su URL accesible. |
| `interface.privacyPolicyURL` | `https://aurafact.com/politicas-de-privacidad` | ✅ Resuelto: la política de privacidad real (actualizada con la sección de asistentes de IA/MCP). |
| `interface.termsOfServiceURL` | `https://aurafact.com/terminos-y-condiciones` | ✅ Resuelto: página de términos y condiciones creada en el front (`(marketing)/terminos-y-condiciones/page.tsx`). |
| `interface.category` | `"Finance"` | Verificar contra el catálogo de categorías del dashboard; si no existe, usar `Productivity` o la categoría equivalente. |
| `publication.countries` | `["EC"]` | ✅ Restringido a Ecuador, mercado cubierto por el SRI y el soporte del producto. |
| Iconos (`logo`, `composerIcon`) | `interface.logo` / `interface.composerIcon` → `./assets/icon.png` (500×500 PNG) + `brandColor` `#059669` | ✅ Resuelto: ícono de la app en `chatgpt/assets/icon.png`, declarado con los campos oficiales de la doc (`logo` y `composerIcon`, rutas con `./` según las path rules). El dashboard además pide subir el ícono manualmente antes de sumir: usa este mismo PNG. |
| `author.email` | No incluido | Opcional; añadir si se quiere un contacto directo en el paquete. |

Además, verificar en el dashboard que la **identidad de desarrollador verificada**
(`developerName`) coincida con `Aurafact` antes de enviar a review.
