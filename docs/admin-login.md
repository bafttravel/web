# Diseño y funcionamiento de `/admin/login`

Esta guía describe cómo está construida la pantalla de acceso del panel administrador de BAFT para poder replicar su diseño y su comportamiento en otro sistema.

## Archivos involucrados

- `app/admin/login/page.tsx`: página cliente, estado de los formularios y operaciones de autenticación.
- `components/auth/AuthPortalShell.tsx`: carcasa visual compartida por el login y la recuperación de contraseña.
- `app/admin/layout.tsx`: aplica la fuente Poppins y el scope `admin-scope`.
- `lib/auth/authConfig.ts`: persistencia, dominios permitidos y límites de seguridad.
- `lib/auth/sessionManager.ts`: sesión local, actividad y bloqueo por intentos fallidos.
- `lib/auth/password-recovery.ts`: normalización del DNI y reglas de contraseña.
- `components/ui/input.tsx`, `button.tsx`, `checkbox.tsx` y `label.tsx`: primitivas UI utilizadas por los formularios.

## Composición visual

La pantalla ocupa todo el viewport con `min-h-screen` y un fondo radial muy claro:

- exterior: degradado radial desde blanco hacia gris azulado (`#EFF3FA` y `#E4EAF3`);
- separación horizontal: `px-4` en móvil y `sm:px-6` en pantallas mayores;
- separación vertical: `py-8` en móvil y `sm:py-10` en pantallas mayores;
- contenedor centrado: `max-w-md`, con altura mínima equivalente al viewport menos el padding vertical;
- tarjeta: fondo blanco translúcido (`bg-white/88`), borde blanco semitransparente, blur y sombra amplia;
- radio de la tarjeta: `30px`;
- padding interno: `px-7 pb-7 pt-6`, aumentando a `sm:px-8 sm:pb-8 sm:pt-7`.

La tarjeta tiene dos capas decorativas absolutas en la parte superior, de `144px` de alto. Son degradados gris azulados muy suaves que aportan profundidad sin introducir una imagen de fondo.

Dentro de la tarjeta el orden es:

1. enlace opcional para volver;
2. icono circular;
3. título;
4. subtítulo;
5. formulario o mensaje de estado;
6. divisor y pie de autoría.

El icono mide `80px` por `80px`, usa radio completo y fondo `#EEF3FF` con icono `#0F1F52`. En el estado exitoso cambia a fondo `#D1FAE5` e icono verde `#059669`.

El título usa aproximadamente `32px`, peso `600`, color `#0B163B` y tracking `-0.03em`. El subtítulo tiene `14px`, interlineado `24px`, color `#66728F` y ancho máximo de `260px`, centrado.

El pie tiene margen superior de `40px`, borde superior `#E6EBF3`, padding superior de `20px`, tamaño `12px` y color `#7B859D`. El enlace de “Tucs Digital” usa peso semibold y color `#0F1F52`.

## Formulario de login

El formulario usa separación vertical de `20px`. Cada campo sigue el mismo patrón:

- etiqueta semibold de `14px`, color `#24335B`;
- contenedor `position: relative`;
- input de `48px` de alto, radio `16px`, borde `#D6DEEC`, fondo blanco y sin sombra;
- texto de entrada de `15px`;
- icono Lucide en color `#7F8AA5`;
- el icono se coloca a la derecha en Email y a la izquierda en Contraseña;
- la contraseña agrega un botón de mostrar/ocultar en la derecha.

Campos y controles:

- **Email**: `type="email"`, `autoComplete="email"`, placeholder “Ingresá tu correo”.
- **Contraseña**: `type="password"` o `text`, `autoComplete="current-password"`, placeholder “Ingresá tu contraseña”.
- **Recordarme**: checkbox marcado inicialmente, controla la persistencia de Firebase.
- **¿Olvidaste tu contraseña?**: muestra la solicitud de un enlace de recuperación por correo.
- **Iniciar sesión**: botón de ancho completo, alto `48px`, radio `16px`, texto semibold y degradado lineal de `#0F1F52` a `#0B2F7D`.

El botón usa la misma sombra en todos los formularios: `0 14px 30px rgba(15,31,82,0.26)`. Cuando está cargando muestra `Loader2` animado antes del texto.

También se muestra el aviso “Bloq Mayús activado.” debajo del campo de contraseña cuando el navegador informa que Caps Lock está activo.

## Estados de la pantalla

La ruta es una sola página cliente y cambia el contenido de la carcasa mediante `view`:

```ts
type ViewState = 'login' | 'recover' | 'recover-success';
```

### 1. Login

- icono: `ShieldCheck`;
- título: “Ingresar a BAFT”;
- subtítulo: “Ingresá con tu cuenta de administración o de vendedor.”;
- sin enlace de regreso.

### 2. Recuperar contraseña

Se solicita el correo de la cuenta y se envía un enlace de Firebase para elegir una contraseña nueva. La pantalla **Revisá tu correo** confirma que se recibió la solicitud.

## Flujo de autenticación

1. Al montar la página se valida el dominio actual mediante `validateAdminDomain()`.
2. Una sesión de Firebase activa consulta sus roles en `/api/auth/access`.
3. Al enviar el login se bloquea el formulario, se configura la persistencia y se llama a `signInWithEmailAndPassword`.
4. Si el acceso es correcto, se limpian los intentos previos y se entra a **Administración** si la cuenta tiene ese permiso, o al **Portal de Vendedores** si tiene solo ese rol. La cuenta reservada para Superadministrador completa la verificación de correo si todavía está pendiente.
5. Si falla, se muestra un toast contextual según el código de Firebase.
6. Cinco fallos dentro de una ventana de 15 minutos bloquean temporalmente el email durante 15 minutos. El contador se actualiza cada segundo en la interfaz.
7. Entre intentos se exige una espera mínima de 3 segundos.

La opción “Recordarme” selecciona `browserLocalPersistence`; si se desmarca, se usa `browserSessionPersistence`. Además se guarda una sesión propia con email, UID, dispositivo, fecha de login, última actividad y preferencia de persistencia.

El panel reutiliza una sola sesión de Firebase por pestaña y consulta los permisos en segundo plano. **Abrir en otra pestaña** en el menú o en el buscador mantiene la sesión, incluso si es temporal. Cerrar una pestaña deja las demás abiertas; **Cerrar sesión** también cierra las pestañas que comparten esa sesión. La persistencia solo cambia al iniciar sesión.

`/vendedor/login` redirige al formulario común en `/admin/login`. Una cuenta con ambos permisos puede abrir el **Portal de vendedores** desde la barra superior de Administración y usar **Volver a Administración** desde Vendedores, con la misma sesión. Si el vendedor todavía usa una contraseña temporal, el portal le pide cambiarla antes de mostrar sus datos.

## Recuperación de contraseña

La recuperación solicita un enlace de Firebase por correo:

```text
POST /api/auth/password-recovery/start
{ email }
```

El servidor resuelve los accesos de la cuenta a partir del correo. Firebase valida el enlace y aplica las reglas de contraseña configuradas en el proyecto.

## Roles y reglas de Firestore

En **Administración → Usuarios y roles** se asignan los accesos **Administrador absoluto** y **Vendedor** por cuenta de Firebase. El primer ingreso de la cuenta administradora existente conserva su acceso y lo vincula a su UID. La baja de la ficha de vendedor conserva la cuenta y sus otros roles.

`tucsdigital@gmail.com` es la cuenta reservada para **Superadministrador**. El rol se activa al consultar los accesos después de iniciar sesión con esa cuenta de Firebase y su correo verificado, y queda vinculado a su UID. Si todavía usa una contraseña temporal de vendedor, debe cambiarla antes. La activación queda registrada en Auditoría. Los demás administradores no pueden cambiar su acceso administrativo ni su correo desde Vendedores.

Para las pantallas que consultan Firestore desde el navegador, reemplazar las condiciones que autorizaban por el correo administrador por este predicado. Las API de administración verifican la cuenta y el rol actuales en el servidor. El reemplazo de las reglas debe estar aplicado antes de revocar el rol del administrador inicial.

```text
function baftAdminMembership(uid) {
  let id = 'admin-' + uid;
  return get(/databases/$(database)/documents/accessRoleControl/$(id)).data.active == true;
}
function isBaftAdmin() {
  return request.auth != null
    && request.auth.token.baftAdmin == true
    && baftAdminMembership(request.auth.uid);
}
```

Los clientes no deben tener permisos de lectura ni escritura directa sobre `accessRoleControl` y `adminProfiles`. Revisar también las reglas amplias o recursivas que puedan alcanzarlas, porque Firestore autoriza si coincide cualquier regla permisiva. Conservar las reglas actuales de catálogo público y las restricciones del portal de vendedores.

## Paleta para replicar

| Uso | Valor |
| --- | --- |
| Título principal | `#0B163B` |
| Azul de acción oscuro | `#0F1F52` |
| Azul de acción profundo | `#0B2F7D` |
| Texto de etiquetas | `#24335B` |
| Texto secundario | `#66728F` |
| Texto auxiliar | `#7B859D` |
| Iconos secundarios | `#7F8AA5` |
| Borde de inputs | `#D6DEEC` |
| Borde de divisor | `#E6EBF3` |
| Fondo del icono | `#EEF3FF` |
| Fondo informativo | `#F8FAFD` |
| Fondo de éxito | `#ECFDF5` |

## Receta de implementación en otro sistema

Separar la pantalla en dos piezas:

1. **Shell de autenticación**: recibe `title`, `subtitle`, `icon`, `children`, un callback opcional de regreso y un estado visual (`default` o `success`). Esta pieza concentra el layout, los degradados, la tarjeta y el footer.
2. **Controlador de autenticación**: mantiene el estado de la vista y las variables de formulario. Debe ser independiente de la presentación para reutilizar el mismo shell en login, recuperación y confirmación.

Para conservar la experiencia visual, mantener un ancho máximo aproximado de `448px`, radios de `16px` en inputs y botones, radio de `30px` en la tarjeta, separación de `20px` entre controles y el botón con degradado azul y sombra amplia.

Para conservar la experiencia de uso, incluir estados de carga, deshabilitar controles durante requests, mostrar errores mediante notificaciones, permitir ver/ocultar contraseñas, detectar Caps Lock y ofrecer un mensaje de bloqueo temporal después de varios intentos fallidos.

## Referencias de código

- Shell visual: `components/auth/AuthPortalShell.tsx`.
- Página y estados: `app/admin/login/page.tsx`.
- Configuración de Firebase: `lib/auth/authConfig.ts`.
- Sesiones y bloqueo: `lib/auth/sessionManager.ts`.
- Reglas de contraseña: `lib/auth/password-recovery.ts`.
