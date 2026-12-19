// Banco de palabras A–Z (incluye Ñ) con cola barajada persistente
// para evitar repetir palabras entre partidas consecutivas.

const ALPHABET = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I',
  'J', 'K', 'L', 'M', 'N', 'Ñ', 'O', 'P', 'Q',
  'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'
];

const WORD_BANK = {
  A: ['AGUA', 'ÁRBOL', 'ANILLO', 'AVIÓN', 'ALMOHADA', 'ARAÑA', 'ABEJA', 'AGUACATE', 'ABRIGO', 'AZÚCAR'],
  B: ['BALLENA', 'BARCO', 'BICICLETA', 'BALÓN', 'BOLSO', 'BANANA', 'BOTELLA', 'BOTÓN', 'BORRADOR', 'BOTA'],
  C: ['CASA', 'CARRO', 'CAMA', 'CUCHARA', 'CUADERNO', 'CONEJO', 'CABALLO', 'COCO', 'CAMISA', 'CAJA'],
  D: ['DADO', 'DEDO', 'DIENTE', 'DELFÍN', 'DULCE', 'DURAZNO', 'DISCO', 'DIAMANTE', 'DINOSAURIO', 'DUCHA'],
  E: ['ELEFANTE', 'ESPEJO', 'ESCOBA', 'ESTRELLA', 'ESCALERA', 'ENSALADA', 'ESCUELA', 'ESPECIAL', 'ESTUDIAR', 'ESPADA'],
  F: ['FOCA', 'FLOR', 'FRESA', 'FUEGO', 'FOCO', 'FALDA', 'FLAUTA', 'FIESTA', 'FAMILIA', 'FOTO'],
  G: ['GATO', 'GORRA', 'GUITARRA', 'GLOBO', 'GALLINA', 'GALLETA', 'GOMA', 'GUANTE', 'GOTA', 'GAFAS'],
  H: ['HIELO', 'HOJA', 'HUEVO', 'HILO', 'HELADO', 'HORMIGA', 'HAMACA', 'HORNO', 'HONGO', 'HUESO'],
  I: ['ISLA', 'IGLESIA', 'INSPECCIONAR', 'IMÁN', 'IGUANA', 'INSECTO', 'INYECCIÓN', 'IDEA', 'INDIO', 'INVIERNO'],
  J: ['JIRAFA', 'JABÓN', 'JUGO', 'JOYA', 'JARRA', 'JUGUETE', 'JAULA', 'JARDÍN', 'JERINGA', 'JUEGO'],
  K: ['KIWI', 'KOALA', 'KILO', 'KIKO', 'KIOSCO', 'KARATE', 'KARAOKE'],
  L: ['LEÓN', 'LUNA', 'LÁPIZ', 'LIBRO', 'LÁMPARA', 'LIMÓN', 'LIMA', 'LECHE', 'LOBO', 'LUPA'],
  M: ['MESA', 'MANO', 'MANZANA', 'MONO', 'MARIPOSA', 'MOCHILA', 'MONEDA', 'MARTILLO', 'MAPA', 'MOTO'],
  N: ['NUBE', 'NIDO', 'NARANJA', 'NARIZ', 'NIÑO', 'NIEVE', 'NUEZ', 'NOTA', 'NAVAJA', 'NOCHE'],
  Ñ: ['ÑATO', 'ÑEQUE', 'ÑAÑO'],
  O: ['OSO', 'OJO', 'OREJA', 'OLLA', 'OLA', 'ORO', 'OVEJA', 'ORUGA', 'OFICINA'],
  P: ['PERRO', 'PATO', 'PELOTA', 'PUERTA', 'PLATO', 'PAN', 'PERA', 'PIÑA', 'PAPEL', 'PEINILLA'],
  Q: ['QUESO', 'QUÍMICA', 'QUINCE', 'QUITO', 'QUINUA'],
  R: ['RATÓN', 'ROSA', 'RELOJ', 'RUEDA', 'REGLA', 'RADIO', 'RAMA', 'RANA', 'RÍO', 'REGALO'],
  S: ['SOL', 'SILLA', 'SAPO', 'SERPIENTE', 'SOMBRERO', 'SOPA', 'SANDÍA', 'SOBRE', 'SUELO', 'SAL'],
  T: ['TIGRE', 'TORTUGA', 'TAZA', 'TELÉFONO', 'TREN', 'TOMATE', 'TIJERA', 'TAPA', 'TAMBOR', 'TABLA'],
  U: ['UVA', 'UÑA', 'UNICORNIO', 'UNIFORME', 'ÚTILES', 'UNIVERSO', 'UNO', 'ÚTIL', 'UNGÜENTO'],
  V: ['VACA', 'VASO', 'VELA', 'VENTANA', 'VESTIDO', 'VIOLÍN', 'VOLCÁN', 'VIENTO', 'VERDE', 'VIAJE'],
  W: ['WAFFLE', 'WEB', 'WIFI', 'WHISKY'],
  X: ['XILÓFONO'],
  Y: ['YEMA', 'YATE', 'YO-YO', 'YOGUR', 'YUCA', 'YEGUA', 'YODO', 'YERBA'],
  Z: ['ZAPATO', 'ZORRO', 'ZANAHORIA', 'ZOOLÓGICO', 'ZANCUDO', 'ZAFIRO', 'ZANJA', 'ZURDO']
};

const POOL_STORAGE_KEY = 'charadas_az_word_pool_v1';

function shuffleArray(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

class WordDeckManager {
  constructor() {
    this.state = this.loadState();
  }

  loadState() {
    try {
      const raw = localStorage.getItem(POOL_STORAGE_KEY);
      if (!raw) return { queues: {}, lastUsed: {} };
      const parsed = JSON.parse(raw);
      return {
        queues: parsed.queues && typeof parsed.queues === 'object' ? parsed.queues : {},
        lastUsed: parsed.lastUsed && typeof parsed.lastUsed === 'object' ? parsed.lastUsed : {}
      };
    } catch {
      return { queues: {}, lastUsed: {} };
    }
  }

  saveState() {
    try {
      localStorage.setItem(POOL_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage quota errors
    }
  }

  resetAll() {
    this.state = { queues: {}, lastUsed: {} };
    ALPHABET.forEach((letter) => {
      this.state.queues[letter] = shuffleArray(WORD_BANK[letter]);
    });
    this.saveState();
  }

  drawWordForLetter(letter) {
    const bank = WORD_BANK[letter] || [];
    if (bank.length === 0) return '';
    if (bank.length === 1) {
      this.state.lastUsed[letter] = bank[0];
      return bank[0];
    }

    let queue = Array.isArray(this.state.queues[letter])
      ? this.state.queues[letter].filter((w) => bank.includes(w))
      : [];

    if (queue.length === 0) {
      queue = shuffleArray(bank);
      const last = this.state.lastUsed[letter];
      if (last && queue[queue.length - 1] === last && queue.length > 1) {
        // Evita que la primera palabra del nuevo ciclo sea igual a la última mostrada
        const swapIdx = Math.floor(Math.random() * (queue.length - 1));
        [queue[queue.length - 1], queue[swapIdx]] = [queue[swapIdx], queue[queue.length - 1]];
      }
    }

    const word = queue.pop();
    this.state.queues[letter] = queue;
    this.state.lastUsed[letter] = word;
    return word;
  }

  // Genera un mazo completo A–Z con una palabra aleatoria no repetida por cada letra
  generateRoundDeck() {
    const deck = ALPHABET.map((letter) => ({
      letter,
      word: this.drawWordForLetter(letter),
      status: 'pending' // 'pending' | 'correct' | 'skipped'
    }));
    this.saveState();
    return deck;
  }
}

window.ALPHABET = ALPHABET;
window.WORD_BANK = WORD_BANK;
window.wordDeckManager = new WordDeckManager();
