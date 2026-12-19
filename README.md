# JUEGO FAMILIA AVEIGA

Aplicación web de charadas de la **A a la Z** (incluye **Ñ**), optimizada para **móvil horizontal**, con mezcla automática de palabras, **Modo Normal acumulativo** y **Modo Torneo de 12 participantes**.

## Reglas de juego
- **→ Deslizar derecha** (o `→` / `Espacio` en PC): Siguiente letra y **+1 punto**.
- **↑ Deslizar arriba** (o `↑` en PC): Pasar a la siguiente letra.
  - Los **primeros 3 pases son gratis** (sin descuento).
  - Después de agotar los 3 pases gratis, cada pase adicional **descuenta 1 punto (-1)**.
- **Tiempo**: 3 minutos por turno (termina al llegar a `00:00` o al completar la letra **Z**).
- **Mezcla automática**: cada vez que se inicia un nuevo juego (normal o torneo) se mezclan las palabras automáticamente sin repetir palabras consecutivas por letra.

## Modo 2 teléfonos (ID de sesión en tiempo real)
- En el **teléfono principal** (el que muestra la **letra A–Z** y controla los gestos) aparece un **ID de juego de 5 dígitos** (por ejemplo `ID: 48291`).
- En el **segundo teléfono**, abre el juego y pulsa **VER SOLO PALABRA** (o abre el enlace copiado con `?visor=48291`).
- Ingresa el **ID de 5 dígitos**: el segundo teléfono se pone en **pantalla morada completa** mostrando **únicamente la palabra en gigante** (sin la letra).
- Cada vez que cambias de palabra en el teléfono principal, **la palabra se actualiza automáticamente** en el segundo teléfono (con destello verde al sumar punto, ámbar al pasar gratis y rojo con `-1`).
- El teléfono principal oculta la palabra automáticamente cuando detecta un segundo dispositivo conectado (puedes mostrarla u ocultarla en cualquier momento con el botón de ojo).

## Modos de juego
1. **Modo Normal**: registra puntos, palabras adivinadas y tiempo de cada participante. Muestra siempre el registro del **último jugador** y la tabla ordenada en vivo. Puedes seguir agregando participantes hasta pulsar **TERMINAR JUEGO**, donde se anuncia el ganador (mayor puntaje; en empate, menor tiempo).
2. **Modo Torneo (12 participantes)**:
   - Ronda 1: 6 duelos (12 → 6 ganadores).
   - Ronda 2: 3 duelos (6 → 3 ganadores).
   - El ganador de Ronda 2 con mejor puntaje / menor tiempo pasa **directo a la Final**.
   - Los otros 2 compiten en la **Semifinal** (el ganador va a la Final y el perdedor queda en **3er lugar**).
   - **Gran Final** y Podio final.

## Cómo subir a GitHub y publicar en Netlify
1. Crea un repositorio nuevo en https://github.com (por ejemplo `juego-familia-aveiga`).
2. Sube todos los archivos de esta carpeta (usando **GitHub Desktop**, **git**, o el botón *Add file → Upload files* de GitHub).
3. En https://app.netlify.com, pulsa **Add new site → Import an existing project → GitHub** y selecciona el repositorio `juego-familia-aveiga`.
4. Netlify detectará automáticamente `netlify.toml` (sin comando de compilación, carpeta `.`). Pulsa **Deploy**.
5. Cada vez que actualices y subas cambios a GitHub, **Netlify se actualizará automáticamente** en unos segundos.
