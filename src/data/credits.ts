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
    notes: 'Зеркало GLB: TUIlmenauAMS/multimedia_programming_seminars. Сжато (WebP + Meshopt), clearcoat-лак, динамические отражения CubeCamera и оптика.',
  },
  {
    category: '3D-модели',
    name: 'Ж/д вагоны, дорожные знаки, светофоры и припаркованный транспорт',
    author: 'Kenney & Quaternius',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://github.com/mintdotgg/free-low-poly-models',
    notes: 'Подборка CC0 GLB (gondola-rail-car, rail-tank-car, street-name-sign, street-traffic-light, luxury-suv, spoiler-sport-sedan, flatbed-delivery-van).',
  },
  {
    category: 'Окружение и текстуры',
    name: 'HDRI зимнего дневного неба: horn-koppe_snow',
    author: 'Poly Haven (Sergej Majboroda)',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://polyhaven.com/a/horn-koppe_snow',
    notes: 'Вечернее окружение синтезируется процедурным кобальтовым куполом PMREM (без лишней загрузки).',
  },
  {
    category: 'Окружение и текстуры',
    name: 'PBR-текстуры: snow_02, asphalt_snow, asphalt_02, brick_wall_001, brown_planks_03, beige_wall_001, blue_plaster_weathered, box_profile_metal_sheet, brick_pavement, plastered_wall_02, painted_plaster_wall',
    author: 'Poly Haven',
    license: 'CC0 1.0 Universal',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://polyhaven.com/textures',
    notes: 'Карты diffuse, normal и roughness оптимизированы в WebP 512×512; дополнены зимней мокрой дорогой (winter_road_*.webp) и фотокарточками ели и берёзы в инее (spruce_card.webp, birch_card.webp).',
  },
  {
    category: 'Внутриигровая архитектура',
    name: '5 реальных знаковых объектов Большого Истока (Главная площадь/ЦКД/Мемориал, Храмовый комплекс, Площадь Бабушкина и Земская школа, ТЦ «ЗЭ-1», Парк и промветка «ЗЭТ») и 172 PBR-поверхности домов',
    author: 'Проект «Большой Исток: Зима 3D»',
    license: 'MIT',
    licenseUrl: 'https://opensource.org/licenses/MIT',
    sourceUrl: 'https://github.com/matvej00/big-istok-winter-3d',
    notes: 'Фото-композитные фасады с мипмапами, анизотропной фильтрацией, картами шероховатости и вечерней подсветкой окон.',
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
