import test from 'node:test';
import assert from 'node:assert/strict';
import { parsingAddressParts, parsingDealLabel, parsingEstateLabel, parsingFloorLabel } from '../utils/crm/parsingCard.mjs';

test('Parsing card uses property type and rooms instead of an imported advertising title', () => {
   assert.equal(parsingEstateLabel({ type_estate: 'flat', rooms: 2, title: 'Терміново! Продам квартиру на Науковій!' }), 'Квартира, 2к');
   assert.equal(parsingEstateLabel({ type_estate: 'Квартира Продаж', rooms: 1 }), 'Квартира, 1к');
   assert.equal(parsingEstateLabel({ type_estate: 'land', rooms: 2 }), 'Ділянка');
   assert.equal(parsingEstateLabel({ type_estate: 'house', rooms: 4 }), 'Будинок, 4к');
   assert.equal(parsingDealLabel({ type_deal: 'sale' }), 'Продаж');
   assert.equal(parsingDealLabel({ type_deal: 'Оренда' }), 'Оренда');
   assert.equal(parsingDealLabel({ type_estate: 'Квартира Продаж' }), 'Продаж');
   assert.equal(parsingDealLabel({}), 'Операцію не вказано');
   assert.equal(parsingFloorLabel({ rooms: 2, floor: 5, floors: 9 }), '5/9');
   assert.equal(parsingFloorLabel({ floor: 12, floors: 5 }), '—');
});

test('Structured address and marked or unmarked source addresses keep house numbers', () => {
   assert.deepEqual(parsingAddressParts({ location: { city: 'Львів', street: 'Липинського', number: '17А' } }), {
      street: 'Липинського, 17А', context: 'Львів', full: 'Львів, Липинського, 17А',
   });
   assert.equal(parsingAddressParts({ location_text: 'Львів, вул. Наукова, 10, кв. 5' }).street, 'Наукова, 10');
   assert.equal(parsingAddressParts({ location_text: 'Львів, Франківський район, Наукова, 10' }).street, 'Наукова, 10');
   assert.equal(parsingAddressParts({ location_text: 'Львів, вул. Героїв УПА, 12/1' }).street, 'Героїв УПА, 12/1');
   assert.equal(parsingAddressParts({ location_text: 'Львів, просп. Червоної Калини, 12-А' }).street, 'Червоної Калини, 12-А');
   assert.equal(parsingAddressParts({ location_text: 'Львів, Мазепи, 21' }).street, 'Мазепи, 21');
});

test('Concatenated Reamak addresses separate street from district and remove repeated place labels', () => {
   const address = parsingAddressParts({ location_text: 'Роксоляни Залізничний район Львівська міська рада, Львів Львів, Левандівка, Роксоляни' });
   assert.equal(address.street, 'Роксоляни');
   assert.equal(address.context, 'Залізничний район Львівська міська рада, Львів, Левандівка');
   assert.equal(parsingAddressParts({ location_text: 'Львів, Франківський район' }).street, 'Вулицю не вказано');
   assert.equal(parsingAddressParts({}).street, 'Вулицю не вказано');
});

test('Saved call-center address wins over stale structured import fields', () => {
   const location = { city: 'Львів', street: 'Стара', number: '99' };
   const updated = parsingAddressParts({ location, location_text: 'Львів, вул. Наукова, 10, кв. 5' });
   assert.equal(updated.street, 'Наукова, 10');
   assert.ok(!updated.context.includes('Стара') && !updated.street.includes('99'));
   assert.equal(parsingAddressParts({ location, location_text: 'Львів, вул. Стара, 12' }).street, 'Стара, 12');
   assert.equal(parsingAddressParts({ location, location_text: 'Львів, вул. Стара' }).street, 'Стара');
   assert.equal(parsingAddressParts({ location, location_text: 'Стара адреса', callCenter: { verifiedAddressText: 'Львів, вул. Липинського, 17' } }).street, 'Липинського, 17');
   assert.equal(parsingAddressParts({ location, location_text: 'Уточнена адреса власника' }).street, 'Уточнена адреса власника');
});
