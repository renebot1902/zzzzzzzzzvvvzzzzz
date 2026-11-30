/* =====================================================================
 * SECTOR OVERRIDE – campaign-levels.js
 * Die Solo-Kampagne „Operation Override“ (Agent 1).
 * Jedes Level ist ein reines Datenobjekt. Neue Level einfach unten an
 * das Array anhängen – siehe kommentiertes LEVEL-TEMPLATE am Dateiende.
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};

  /* Bonusziel-Typen (werden von der Engine-Statistik ausgewertet):
   *  sectorsBy   {n, t}    – n Sektoren gleichzeitig spätestens nach t Sekunden
   *  holdSectors {n}       – irgendwann n Sektoren gleichzeitig halten
   *  hijack      {n}       – n Fahrzeuge kapern (Fahrer ausgeschaltet → übernommen)
   *  repair      {n}       – n Brücken reparieren
   *  hqHealth    {frac}    – eigene Kommandozentrale fällt nie unter frac (0..1)
   *  losses      {max}     – höchstens max eigene Einheiten verlieren
   */
  SO.CAMPAIGN = [
    /* ================================================================ */
    {
      id: 1,
      name: 'Brückenkopf Delta',
      subtitle: 'Mission 1 · Grasdelta',
      biome: 'delta',
      difficulty: 'rekrut',
      parTime: 540,
      briefing: 'Kommandant, das Vanguard Syndicate hat das Flussdelta besetzt. Unsere Vorhut ist am Südufer gelandet.\n\nTempo entscheidet: Jeder Sektor, den du hältst, beschleunigt die Produktion in ALLEN deinen Fabriken. Schick deine Truppen sofort zu den Flaggen am Südufer.\n\nDanach halte die Hauptbrücke im Westen – über sie rollen die Vorstöße des Gegners. Die Ostbrücke ist gesprengt.',
      tips: [
        'Flagge berühren = Sektor gehört dir – samt Fabriken und Türmen.',
        'Buggys sind die schnellsten Flaggen-Sprinter.',
        'Tippe eine eigene Fabrik an, um ihre Produktion zu wählen.'
      ],
      objectives: {
        primary: 'Zerstöre die Kommandozentrale des Vanguard Syndicate.',
        bonus: { type: 'sectorsBy', n: 5, t: 120, text: 'Halte innerhalb von 2 Minuten 5 Sektoren.' }
      },
      players: [
        { slot: 0, team: 0, human: true },
        { slot: 1, team: 1, diff: 'rekrut' }
      ],
      map: {
        name: 'Brückenkopf Delta', biome: 'delta', w: 64, h: 48, seed: 101,
        shapes: [
          { t: 'w', line: [[-2, 20], [14, 21], [26, 24], [38, 26], [50, 25], [66, 28]], width: 3.4, wobble: 1 },
          { t: 'w', line: [[31, 25], [33, 14], [31, 4], [33, -2]], width: 2.6, wobble: 0.8 },
          { t: 'm', circle: [12, 30, 2.4], wobble: 1 },
          { t: 'm', circle: [44, 37, 3], wobble: 1 },
          { t: 'r', circle: [26, 41, 2.4], wobble: 1 },
          { t: 'r', circle: [58, 41, 2.6], wobble: 1 },
          { t: 'r', circle: [10, 7, 2.2], wobble: 1 },
          { t: 'r', circle: [44, 18, 1.8], wobble: 0.8 },
          { t: 's', line: [[9, 38], [15, 33], [20, 29], [20, 16], [25, 10], [40, 10], [50, 8], [55, 7]], width: 1, over: 'gm' },
          { t: 's', line: [[9, 38], [30, 38], [46, 31]], width: 1, over: 'gm' }
        ],
        bridges: [{ line: [20, 17, 20, 28], width: 2 }, { line: [26, 10, 38, 10], width: 2 }, { line: [48, 21, 48, 31], width: 2, broken: true }],
        flags: [[14, 43], [16, 31], [32, 35], [46, 42], [8, 14], [24, 16], [42, 5], [47, 16]],
        hq: [[0, 5, 38], [1, 55, 5]],
        buildings: [['barracks', 18, 33], ['factory', 34, 39], ['turret', 22, 28, -1], ['barracks', 10, 15], ['turret', 24, 19, -1], ['factory', 44, 7], ['barracks', 54, 10], ['turret', 9, 36, 0], ['turret', 53, 4, 1]],
        units: [['striker', 0, 9, 37, 4], ['buggy', 0, 9, 42, 2], ['striker', 1, 52, 9, 4], ['gunner', 1, 50, 7, 1], ['buggy', 1, 58, 10, 1]]
      }
    },
    /* ================================================================ */
    {
      id: 2,
      name: 'Stahl-Hinterhalt',
      subtitle: 'Mission 2 · Wüsten-Canyon',
      biome: 'canyon',
      difficulty: 'rekrut',
      parTime: 660,
      briefing: 'Aufklärung meldet eine schwere Panzerkolonne im Canyon. Vanguard setzt fast nur auf Stahl – Infanterie haben sie kaum.\n\nDas ist deine Chance: Marksmen schalten Fahrer aus, ohne das Fahrzeug zu zerstören. EMP-Saboteure frieren die Kolonne vorher ein. Danach steigt deine Infanterie ein – und die Panzer kämpfen für uns.\n\nIm Tal stehen außerdem zwei verlassene Strike-Tanks. Hol sie dir.',
      tips: [
        'Marksman auswählen → feindliches Fahrzeug antippen = gezielter Fahrer-Schuss.',
        'Leeres Fahrzeug (grau) mit Infanterie antippen = kapern.',
        'EMP-Saboteure werfen automatisch, sobald Fahrzeuge in Reichweite sind.'
      ],
      objectives: {
        primary: 'Zerstöre die Kommandozentrale des Vanguard Syndicate.',
        bonus: { type: 'hijack', n: 3, text: 'Kapere mindestens 3 Fahrzeuge.' }
      },
      players: [
        { slot: 0, team: 0, human: true },
        { slot: 1, team: 1, diff: 'rekrut', bias: { tank: 3, titan: 1.6, buggy: 1.2, apc: 0.4, striker: 0.35, gunner: 0.15, marksman: 0.1, rocket: 0.3, pioneer: 0.6 } }
      ],
      map: {
        name: 'Stahl-Hinterhalt', biome: 'canyon', w: 64, h: 48, seed: 202,
        shapes: [
          { t: 'r', line: [[-2, 4], [14, 7], [30, 5], [44, 8], [66, 5]], width: 4.4, wobble: 1.6 },
          { t: 'r', line: [[-2, 43], [16, 40], [32, 43], [48, 40], [66, 43]], width: 4.4, wobble: 1.6 },
          { t: 'r', circle: [22, 22, 2.8], wobble: 1.2 },
          { t: 'r', circle: [40, 25, 2.8], wobble: 1.2 },
          { t: 'r', circle: [31, 13, 2], wobble: 1 },
          { t: 'r', circle: [31, 35, 1.8], wobble: 1 },
          { t: 'w', ellipse: [32, 29, 3.2, 2], wobble: 0.6 },
          { t: 'm', circle: [18, 33, 2.2], wobble: 1 },
          { t: 's', line: [[7, 24], [18, 18], [32, 19], [45, 21], [57, 23]], width: 1, over: 'gm' }
        ],
        bridges: [],
        flags: [[14, 14], [13, 31], [25, 29], [31, 19], [38, 31], [45, 14], [48, 28]],
        hq: [[0, 3, 22], [1, 58, 21]],
        buildings: [['lab', 7, 17], ['barracks', 7, 27], ['factory', 52, 15], ['factory', 52, 28], ['turret', 34, 22, -1]],
        units: [['marksman', 0, 9, 22, 3], ['emp', 0, 10, 25, 2], ['striker', 0, 10, 20, 3],
          ['tank', 1, 46, 21, 3], ['titan', 1, 50, 22, 1], ['striker', 1, 55, 25, 1],
          ['tank', -1, 27, 24, 1], ['tank', -1, 35, 33, 1]]
      }
    },
    /* ================================================================ */
    {
      id: 3,
      name: 'Zerbrochene Passage',
      subtitle: 'Mission 3 · Wüsten-Canyon',
      biome: 'canyon',
      difficulty: 'taktiker',
      parTime: 720,
      briefing: 'Der Fluss trennt uns vom Gegner – und alle Brücken sind gesprengt. Wer zuerst übersetzt, diktiert den Krieg.\n\nTech-Pioniere bauen gesprengte Brücken in Sekunden wieder auf. Jetpack-Springer springen über Flüsse und Schluchten und klauen unbewachte Flaggen im Hinterland.\n\nAchtung: Auch Vanguard hat Pioniere. Jede reparierte Brücke ist ein Weg in beide Richtungen.',
      tips: [
        'Pionier auswählen → gesprengte Brücke antippen = Reparatur.',
        'Jetpack-Springer springen automatisch, wenn der Fußweg zu lang ist.',
        'Titan & Rocket-Trooper können Brücken wieder sprengen (Knopf „Sprengen“).'
      ],
      objectives: {
        primary: 'Zerstöre die Kommandozentrale des Vanguard Syndicate.',
        bonus: { type: 'repair', n: 2, text: 'Repariere mindestens 2 Brücken.' }
      },
      players: [
        { slot: 0, team: 0, human: true },
        { slot: 1, team: 1, diff: 'taktiker' }
      ],
      map: {
        name: 'Zerbrochene Passage', biome: 'canyon', w: 64, h: 48, seed: 303,
        shapes: [
          { t: 'w', line: [[-2, 24], [12, 22], [24, 26], [36, 23], [48, 26], [66, 23]], width: 3.4, wobble: 0.9 },
          { t: 'r', line: [[20, -2], [21, 8], [19, 15]], width: 2.2, wobble: 0.6 },
          { t: 'r', line: [[42, 3], [44, 10], [41, 18]], width: 2.2, wobble: 0.6 },
          { t: 'r', line: [[22, 49], [23, 40], [21, 33]], width: 2.2, wobble: 0.6 },
          { t: 'r', line: [[44, 32], [46, 40], [43, 49]], width: 2.2, wobble: 0.6 },
          { t: 'r', circle: [8, 10, 2.2], wobble: 1 },
          { t: 'r', circle: [56, 38, 2.2], wobble: 1 },
          { t: 'm', circle: [32, 16, 2.2], wobble: 1 },
          { t: 'm', circle: [32, 33, 2.2], wobble: 1 },
          { t: 's', line: [[9, 40], [14, 30], [12, 19], [14, 8], [26, 4], [52, 6]], width: 1, over: 'gm' },
          { t: 's', line: [[9, 40], [32, 40], [52, 30], [52, 18], [55, 8]], width: 1, over: 'gm' }
        ],
        bridges: [{ line: [12, 18, 12, 28], width: 2, broken: true }, { line: [32, 19, 32, 30], width: 2, broken: true }, { line: [52, 19, 52, 30], width: 2, broken: true }],
        flags: [[6, 30], [30, 38], [36, 30], [54, 42], [10, 16], [30, 10], [34, 18], [56, 14]],
        hq: [[0, 5, 40], [1, 56, 5]],
        buildings: [['lab', 11, 42], ['barracks', 26, 42], ['factory', 50, 38], ['lab', 50, 4], ['barracks', 28, 4], ['factory', 6, 7], ['turret', 33, 27, -1], ['turret', 31, 20, -1]],
        units: [['pioneer', 0, 9, 38, 2], ['jetpack', 0, 11, 39, 2], ['striker', 0, 9, 42, 3],
          ['pioneer', 1, 54, 9, 1], ['striker', 1, 52, 9, 3], ['jetpack', 1, 57, 10, 1]]
      }
    },
    /* ================================================================ */
    {
      id: 4,
      name: 'Inselsturm',
      subtitle: 'Mission 4 · Solar-Archipel',
      biome: 'archipel',
      difficulty: 'taktiker',
      parTime: 840,
      briefing: 'Das Solar-Archipel versorgt die halbe Front mit Energie. Vanguard hält die nördlichen Inseln und hat Phantom-Railguns an den Brücken versteckt.\n\nBrücken sind Todesfallen. Hover-Skimmer gleiten über das Wasser und fallen den Gegnern in die Flanke – nutze sie, um Inseln ohne Brücke zu erobern.\n\nPhantome tarnen sich im Stillstand. Nahe Einheiten oder ein Drohnenträger decken sie auf.',
      tips: [
        'Hover-Skimmer fahren über Wasser – ideal für Inseln ohne Brücke.',
        'Ein Aegis-Drohnenträger enttarnt Phantome in großem Umkreis.',
        'Getarnte Phantome verraten sich beim ersten Schuss.'
      ],
      objectives: {
        primary: 'Zerstöre die Kommandozentrale des Vanguard Syndicate.',
        bonus: { type: 'holdSectors', n: 7, text: 'Halte 7 Sektoren gleichzeitig.' }
      },
      players: [
        { slot: 0, team: 0, human: true },
        { slot: 1, team: 1, diff: 'taktiker', bias: { phantom: 2.4, hover: 1.6, tank: 1.2 } }
      ],
      map: {
        name: 'Inselsturm', biome: 'archipel', w: 80, h: 60, base: 'w', seed: 404,
        shapes: [
          { t: 'g', ellipse: [9, 50, 9, 8], wobble: 1.5 },
          { t: 'g', ellipse: [70, 9, 9, 8], wobble: 1.5 },
          { t: 'g', ellipse: [28, 50, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [12, 30, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [40, 30, 8, 6], wobble: 1.5 },
          { t: 'g', ellipse: [52, 50, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [28, 10, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [52, 10, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [68, 30, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [72, 52, 4, 3.5], wobble: 1 },
          { t: 'r', circle: [40, 30, 2], wobble: 0.6 },
          { t: 'm', circle: [12, 30, 1.8], wobble: 0.6 },
          { t: 'm', circle: [68, 30, 1.8], wobble: 0.6 },
          { t: 's', line: [[8, 48], [16, 49], [28, 50]], width: 1, over: 'gm' },
          { t: 's', line: [[70, 10], [60, 10], [52, 10]], width: 1, over: 'gm' }
        ],
        bridges: [
          { line: [17, 50, 23, 50], width: 2 }, { line: [10, 42, 11, 35], width: 2 },
          { line: [33, 48, 36, 35], width: 2 }, { line: [57, 11, 64, 10], width: 2 },
          { line: [69, 17, 68, 25], width: 2 }, { line: [44, 25, 48, 15], width: 2 },
          { line: [33, 12, 46, 11], width: 1.6, broken: true }, { line: [57, 48, 66, 50], width: 1.6 }
        ],
        flags: [[28, 49], [12, 29], [40, 33], [52, 49], [28, 9], [52, 10], [68, 29], [72, 52]],
        hq: [[0, 4, 49], [1, 73, 6]],
        buildings: [['lab', 9, 54], ['barracks', 13, 45], ['factory', 25, 52], ['lab', 66, 4], ['factory', 66, 13], ['barracks', 50, 6],
          ['turret', 43, 29, -1], ['turret', 70, 27, -1]],
        units: [['hover', 0, 12, 51, 2], ['striker', 0, 8, 46, 3], ['buggy', 0, 11, 49, 1],
          ['phantom', 1, 46, 19, 1], ['phantom', 1, 66, 22, 1], ['striker', 1, 70, 12, 3], ['hover', 1, 72, 14, 1]]
      }
    },
    /* ================================================================ */
    {
      id: 5,
      name: 'Zitadelle Omega',
      subtitle: 'Mission 5 · Tech-Zitadelle',
      biome: 'zitadelle',
      difficulty: 'kommandant',
      parTime: 1200,
      briefing: 'Das Herz des Syndicate: Zitadelle Omega. Zwei Festungen mit eigenen Kommandozentralen, Wassergräben, Toren und einem Kommandanten, der an zwei Fronten gleichzeitig angreift.\n\nDu musst BEIDE Kommandozentralen zerstören. Halte deine Basis, während du die schwächere Festung zuerst knackst.\n\nDein Aegis-Drohnenträger schützt Verbündete mit einem Energieschild. Titans sprengen die Tor-Barrieren.',
      tips: [
        'Beide feindlichen Kommandozentralen müssen fallen.',
        'Drohnenträger-Schild: −40 % Schaden für alle Verbündeten im Umkreis.',
        'Pioniere reparieren deine Kommandozentrale und Türme.'
      ],
      objectives: {
        primary: 'Zerstöre beide Kommandozentralen der Zitadelle Omega.',
        bonus: { type: 'hqHealth', frac: 0.5, text: 'Deine Kommandozentrale behält über 50 % Struktur.' }
      },
      players: [
        { slot: 0, team: 0, human: true },
        { slot: 1, team: 1, diff: 'kommandant', cap: 22 },
        { slot: 3, team: 1, diff: 'kommandant', cap: 22 }
      ],
      map: {
        name: 'Zitadelle Omega', biome: 'zitadelle', w: 80, h: 60, seed: 505,
        shapes: [
          { t: 'r', line: [[40, -2], [40, 10], [39, 22]], width: 3.4, wobble: 1 },
          { t: 'w', line: [[-2, 17], [8, 18], [18, 16], [22, 8], [21, -2]], width: 2.6, wobble: 0.4 },
          { t: 'w', line: [[82, 17], [72, 18], [62, 16], [58, 8], [59, -2]], width: 2.6, wobble: 0.4 },
          { t: 'r', circle: [20, 38, 2.6], wobble: 1 },
          { t: 'r', circle: [60, 38, 2.6], wobble: 1 },
          { t: 'r', circle: [40, 32, 2], wobble: 1 },
          { t: 'm', circle: [12, 46, 2.6], wobble: 1 },
          { t: 'm', circle: [68, 46, 2.6], wobble: 1 },
          { t: 's', line: [[40, 50], [40, 40], [28, 30], [14, 22], [10, 10]], width: 1.2, over: 'gm' },
          { t: 's', line: [[40, 40], [52, 30], [66, 22], [70, 10]], width: 1.2, over: 'gm' }
        ],
        bridges: [{ line: [12, 14, 13, 21], width: 2 }, { line: [17, 9, 24, 10], width: 2 }, { line: [67, 14, 66, 21], width: 2 }, { line: [56, 10, 63, 9], width: 2 }],
        flags: [[28, 26], [52, 26], [8, 30], [72, 30], [26, 4], [54, 4], [24, 48], [56, 48]],
        hq: [[0, 38, 52], [1, 6, 5], [1, 70, 5]],
        buildings: [['lab', 33, 52], ['barracks', 44, 52], ['factory', 38, 46],
          ['barracks', 13, 4], ['factory', 4, 11], ['barracks', 64, 4], ['factory', 73, 11], ['lab', 46, 4],
          ['turret', 11, 12, 1], ['turret', 15, 9, 1], ['turret', 68, 12, 1], ['turret', 64, 9, 1],
          ['barrier', 12, 13], ['barrier', 67, 13], ['turret', 26, 28, -1], ['turret', 53, 28, -1], ['turret', 35, 49, 0], ['turret', 45, 49, 0]],
        units: [['drone', 0, 40, 49, 1], ['titan', 0, 40, 47, 1], ['tank', 0, 37, 48, 2], ['striker', 0, 42, 50, 4], ['pioneer', 0, 36, 50, 2], ['rocket', 0, 43, 48, 2],
          ['tank', 1, 10, 9, 1], ['striker', 1, 8, 12, 3], ['tank', 1, 70, 9, 1], ['striker', 1, 72, 12, 3]]
      }
    }
  ];

  /* Karten werden beim ersten Zugriff gebaut und gecacht */
  const cache = {};
  SO.getLevelMap = function (level) {
    if (!cache[level.id]) cache[level.id] = SO.MapBuilder.build(level.map);
    return cache[level.id];
  };
  SO.getLevel = id => SO.CAMPAIGN.find(l => l.id === id) || null;

  /* ====================================================================
   * LEVEL-TEMPLATE – zum Erweitern kopieren, ins Array oben einfügen
   * und die id fortlaufend vergeben (6, 7, 8 …). Fertig!
   * --------------------------------------------------------------------
   * {
   *   id: 6,                                   // fortlaufende Nummer
   *   name: 'Mein neues Level',
   *   subtitle: 'Mission 6 · Grasdelta',
   *   biome: 'delta',                          // delta | canyon | archipel | zitadelle
   *   difficulty: 'kommandant',                // Anzeige im Menü
   *   parTime: 900,                            // Sekunden für den Zeit-Stern
   *   briefing: 'Absatz 1\n\nAbsatz 2',
   *   tips: ['Tipp 1', 'Tipp 2'],
   *   rules: { hqFlag: false, territory: 0, timeLimit: 0, speed: 'normal' }, // optional
   *   objectives: {
   *     primary: 'Zerstöre die feindliche Kommandozentrale.',
   *     bonus: { type: 'losses', max: 15, text: 'Verliere höchstens 15 Einheiten.' }
   *   },
   *   players: [
   *     { slot: 0, team: 0, human: true },
   *     { slot: 1, team: 1, diff: 'kommandant', cap: 40,
   *       bias: { tank: 2, rocket: 1.5 } }      // optional: KI-Vorlieben
   *   ],
   *   map: {                                   // MapBuilder-Spezifikation (siehe maps.js)
   *     name: 'Mein neues Level', biome: 'delta', w: 64, h: 48, seed: 606,
   *     base: 'g',                             // Grundterrain: g Gras, w Wasser …
   *     shapes: [
   *       { t: 'w', line: [[0, 24], [64, 24]], width: 3, wobble: 1 },   // Fluss
   *       { t: 'r', circle: [20, 10, 3], wobble: 1 },                   // Felsen
   *       { t: 's', line: [[5, 40], [60, 8]], width: 1, over: 'gm' }    // Straße
   *     ],
   *     bridges: [{ line: [32, 20, 32, 28], width: 2, broken: false }],
   *     flags: [[10, 30], [30, 34], [50, 14]],  // Sektoren werden automatisch berechnet
   *     hq: [[0, 4, 40], [1, 57, 4]],           // [team, x, y] (3×3, linke obere Ecke)
   *     buildings: [['barracks', 12, 36], ['factory', 48, 10], ['lab', 30, 30],
   *                 ['turret', 32, 18, -1], ['barrier', 20, 24]],
   *     units: [['striker', 0, 8, 38, 3], ['tank', -1, 30, 24, 1]] // -1 = leeres Fahrzeug
   *   }
   * }
   * ==================================================================== */

  if (typeof module !== 'undefined' && module.exports) module.exports = SO;
})(typeof window !== 'undefined' ? window : globalThis);
