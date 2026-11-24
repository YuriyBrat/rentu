const clean = value => typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim() : '';
const key = value => clean(value).toLocaleLowerCase('uk-UA').replace(/[’ʼ`]/g, "'");
const STREET_PREFIX = /^(?:вулиця\s+|вул\.?\s*|проспект\s+|просп\.\s*|провулок\s+|пров\.\s*|площа\s+|пл\.\s*|бульвар\s+|бул\.\s*)/iu;
const STREET_MARKER = /(?:^|\s)((?:вулиця\s+|вул\.\s*|вул\s+|проспект\s+|просп\.\s*|провулок\s+|пров\.\s*|площа\s+|пл\.\s*|бульвар\s+|бул\.\s*|набережна\s+|узвіз\s+|шосе\s+).+)/iu;
const HOUSE_NUMBER = /^(?:буд(?:инок)?\.?\s*)?\d+[\p{L}]?(?:\s*[-/]\s*[\d\p{L}]+)*$/iu;
const GEO = /(?:район|р-н|область|обл\.|міська рада|селищна рада|територіальна громада)/iu;

export function parsingEstateLabel(item = {}) {
   const value = clean(item.type_estate) || clean(item.title);
   let type = 'Нерухомість';
   if (/студі[яїю]/iu.test(value)) type = 'Квартира-студія';
   else if (/кварт|^(?:flat|apartment)$/iu.test(value)) type = 'Квартира';
   else if (/кімнат|^(?:room)$/iu.test(value)) type = 'Кімната';
   else if (/будин|будівл|котедж|таунхаус|^(?:house|townhouse)$/iu.test(value)) type = 'Будинок';
   else if (/земл|ділян|^(?:land|plot)$/iu.test(value)) type = 'Ділянка';
   else if (/паркоміс|паркінг|^(?:parking)$/iu.test(value)) type = 'Паркомісце';
   else if (/гараж|^(?:garage)$/iu.test(value)) type = 'Гараж';
   else if (/комерц|офіс|магазин|приміщ|склад|^(?:commerce|commercial|office)$/iu.test(value)) type = 'Комерція';
   else if (clean(item.type_estate)) type = clean(item.type_estate);
   const rooms = Number(item.rooms);
   return Number.isFinite(rooms) && rooms > 0 && !['Ділянка', 'Гараж', 'Паркомісце'].includes(type)
      ? `${type}, ${rooms}к` : type;
}

export function parsingDealLabel(item = {}) {
   const value = clean(item.type_deal) || clean(item.type_estate);
   if (/подобов|посуточ|daily/iu.test(value)) return 'Подобова оренда';
   if (/оренд|аренд|rent|lease/iu.test(value)) return 'Оренда';
   if (/прод|sale|sell/iu.test(value)) return 'Продаж';
   return clean(item.type_deal) || 'Операцію не вказано';
}

export function parsingFloorLabel(item = {}) {
   const floor = Number(item.floor), floors = Number(item.floors);
   return floor > 0 && floors > 0 && floor <= floors && floors <= 40 ? `${floor}/${floors}` : '—';
}

export function parsingAddressParts(item = {}) {
   // The editable text is authoritative: structured import fields can describe an old street/house.
   const text = clean(item.callCenter?.verifiedAddressText) || clean(item.location_text);
   const location = item.location || {};
   const city = clean(location.city);
   const structuredStreet = clean(location.street);
   const full = text || [city, structuredStreet, clean(location.number)].filter(Boolean).join(', ');
   if (!text) return {
      street: [structuredStreet, clean(location.number)].filter(Boolean).join(', ') || 'Вулицю не вказано',
      context: city, full,
   };
   const parts = text.split(/[,;\n]+/).map(clean).filter(Boolean);
   // Reamak can concatenate the street and district before the first comma.
   const districtSplit = parts[0]?.match(/^(.+?)\s+([\p{L}’'ʼ-]+\s+(?:район|р-н)(?:\s|$).*)$/iu);
   if (districtSplit) parts.splice(0, 1, districtSplit[1], districtSplit[2]);
   const isCity = value => key(value) === key(city) && !!city
      || /^(?:м(?:\.|\s)\s*|місто\s+|село\s+|с\.?\s+|смт\.?\s+)/iu.test(value)
      || /^(?:Львів|Львів Львів|Винники|Брюховичі|Сокільники|Зимна Вода|Трускавець)$/iu.test(value);
   const eligible = value => !GEO.test(value) && !isCity(value) && !HOUSE_NUMBER.test(value) && !/^(?:кв\.?|квартира)\s*\d/iu.test(value);
   let streetIndex = parts.findIndex(value => STREET_MARKER.test(value));
   if (streetIndex < 0 && structuredStreet) streetIndex = parts.findIndex(value => key(value).includes(key(structuredStreet)) && eligible(value));
   if (streetIndex < 0 && districtSplit) streetIndex = 0;
   if (streetIndex < 0) {
      // Unmarked addresses conventionally finish with the street, then a separate house number.
      streetIndex = parts.findLastIndex(eligible);
   }
   if (streetIndex < 0) return { street: 'Вулицю не вказано', context: text, full };
   const streetPart = parts[streetIndex];
   let street = clean(streetPart.match(STREET_MARKER)?.[1] || streetPart);
   let beforeStreet = '';
   if (streetPart.match(STREET_MARKER)) beforeStreet = clean(streetPart.slice(0, streetPart.indexOf(street)));
   street = street.replace(STREET_PREFIX, '').replace(/\s+(?:вулиця|вул\.)$/iu, '').trim();
   const numberIndex = HOUSE_NUMBER.test(parts[streetIndex + 1] || '') ? streetIndex + 1 : -1;
   if (numberIndex >= 0) street += `, ${parts[numberIndex]}`;
   const context = [], seen = new Set();
   for (const value of [beforeStreet, ...parts.filter((_, index) => index !== streetIndex && index !== numberIndex)]) {
      const cleaned = clean(value).replace(/(^|\s)([\p{L}’'ʼ-]+)(?:\s+\2)+(?=\s|$)/giu, '$1$2');
      if (!cleaned || HOUSE_NUMBER.test(cleaned) || /^(?:кв\.?|квартира)\s*\d/iu.test(cleaned)) continue;
      const normalized = key(cleaned);
      if (seen.has(normalized) || normalized === key(streetPart) || normalized === key(street)) continue;
      seen.add(normalized); context.push(cleaned);
   }
   if (!context.length && city && !key(street).includes(key(city))) context.push(city);
   return { street, context: context.join(', '), full };
}
