export interface CreditEntry {
  category: 'Геоданные' | '3D-модели' | 'Окружение и текстуры' | 'Движок и библиотеки' | 'Внутриигровая архитектура';
  name: string;
  author: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  notes: string;
}

export const CREDITS_LIST: CreditEntry[] = [
  {
    category: 'Геоданные',
    name: 'Контуры зданий, этажность, дороги, ж/д ветки, р. Исеть и POIs п. Большой Исток',
    author: 'Участники OpenStreetMap',
    license: 'ODbL 1.0',
    licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    sourceUrl: 'https://www.openstreetmap.org/relation/16734229',
    notes: 'Сысертский м.о., Свердловская область. Выгрузка через Overpass API, разбиение на чанки 250×250 м.',
  },
  {
    category: 'Геоданные',
    name: 'Рельеф местности (Terrarium Elevation Tiles, z13)',
    author: 'Mapzen / Amazon Web Services Open Data',
    license: 'Public DEM / Open Data',
    licenseUrl: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    sourceUrl: 'https://registry.opendata.aws/terrain-tiles/',
    notes: 'Контрольная сверка высот через Open-Meteo Elevation API (Copernicus GLO-30).',
  },
  {
    category: '3D-модели',
    name: 'Old Car — VAZ 2107 (ВАЗ-2107 «Жигули»)',
    author: 'Arkady Gribachev',
    license: 'CC-BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://sketchfab.com/3d-models/old-car-vaz-2107-91270dab9d1a47c7ba7ffaaf8c8b0beb',
    notes: 'Зеркало GLB: TUIlmenauAMS/multimedia_programming_seminars. Сжато (WebP + Meshopt) и снабжено отдельными вращающимися колёсами и оптикой.',
  },
  {
    category: '3D-модели',
    name: 'Деревья, новогодняя ель, снеговик, ж/д вагоны, дорожные знаки, городской транспорт',
    author: 'Kenney & Quaternius',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://github.com/mintdotgg/free-low-poly-models',
    notes: 'Совместная подборка CC0 GLB из официальных наборов Kenney (kenney.nl) и Quaternius (quaternius.com).',
  },
  {
    category: 'Окружение и текстуры',
    name: 'HDRI зимнего неба: horn-koppe_snow (день), blaubeuren_night (вечер)',
    author: 'Poly Haven (Sergej Majboroda / Andreas Mischok)',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://polyhaven.com/a/horn-koppe_snow',
    notes: 'Вечерняя карта неба подгружается лениво при переключении времени суток.',
  },
  {
    category: 'Окружение и текстуры',
    name: 'PBR-текстуры: snow_02, asphalt_snow',
    author: 'Poly Haven',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://polyhaven.com/a/snow_02',
    notes: 'Карты diffuse, normal и roughness оптимизированы в WebP 512×512.',
  },
  {
    category: 'Внутриигровая архитектура',
    name: '5 реальных знаковых объектов Большого Истока (Главная площадь/ЦКД/Мемориал, Храмовый комплекс, Площадь Бабушкина и Земская школа, ТЦ «Зэ 1», Парк и промветка «ЗЭТ») и 180+ процедурных поверхностей домов',
    author: 'Проект «Большой Исток: Зима 3D»',
    license: 'MIT',
    licenseUrl: 'https://opensource.org/licenses/MIT',
    sourceUrl: 'https://github.com/matvej00/big-istok-winter-3d',
    notes: 'Процедурная генерация текстур с мипмапами и анизотропной фильтрацией на стороне клиента.',
  },
  {
    category: 'Движок и библиотеки',
    name: 'Three.js, cannon-es, Vite, TypeScript',
    author: 'Сообщества с открытым исходным кодом',
    license: 'MIT / Apache-2.0',
    licenseUrl: 'https://opensource.org/licenses/MIT',
    sourceUrl: 'https://threejs.org/',
    notes: 'WebGL2-рендеринг и физический движок подвески RaycastVehicle.',
  },
];
