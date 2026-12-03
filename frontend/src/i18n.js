import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

const resources = {
  en: {
    translation: {
      materials: {
        title: 'Materials database',
        category: 'Category',
        material: 'Material',
        unit: 'Unit',
        quantity: 'Standard qty',
        cost: 'Cost (ETB)',
        notes: 'Notes',
        add: 'Add custom material',
        types: { concrete: 'Concrete', cement: 'Cement', rebar: 'Rebar', sand: 'Sand', aggregate: 'Aggregate' }
      },
      fraud: {
        title: 'Risk & fraud',
        analyze: 'Analyze delivery',
        quantity: 'Actual quantity',
        expectedQuantity: 'Expected quantity',
        price: 'Actual price (per unit)',
        marketPrice: 'Market price (per unit)',
        review: 'Review',
        blocked: 'Blocked',
        phone: 'Supplier phone'
      },
      ai: { greeting: 'What can I help you with?' }
    }
  },
  am: {
    translation: {
      materials: {
        title: 'የግንባታ እቃዎች ዝርዝር',
        category: 'ምድብ',
        material: 'እቃ',
        unit: 'መለኪያ',
        quantity: 'መደበኛ መጠን',
        cost: 'ዋጋ (ብር)',
        notes: 'ማስታወሻ',
        add: 'አዲስ እቃ ጨምር',
        types: { concrete: 'ኮንክሪት', cement: 'ሲሚንቶ', rebar: 'ብረት', sand: 'አሸዋ', aggregate: 'ጠጠር' }
      },
      fraud: {
        title: 'የአደጋ እና ማጭበርበር ምርመራ',
        analyze: 'አቅርቦትን መርምር',
        quantity: 'ትክክለኛ መጠን',
        expectedQuantity: 'የሚጠበቀው መጠን',
        price: 'ትክክለኛ ዋጋ (በመለኪያ)',
        marketPrice: 'የገበያ ዋጋ (በመለኪያ)',
        review: 'እንደገና ይመርምሩ',
        blocked: 'ታግዷል',
        phone: 'የአቅራቢ ስልክ'
      },
      ai: { greeting: 'እንዴት ልርዳዎ?' }
    }
  },
  or: {
    translation: {
      materials: {
        title: 'Galmee meeshaalee ijaarsaa',
        category: 'Ramaddii',
        material: 'Meeshaa',
        unit: 'Safartuu',
        quantity: 'Baay’ina idilee',
        cost: 'Gatii (ETB)',
        notes: 'Yaadannoo',
        add: 'Meeshaa haaraa dabali',
        types: { concrete: 'Konkiriitii', cement: 'Simintoo', rebar: 'Sibiila', sand: 'Cirrachaa', aggregate: 'Dhagaa xixiqqaa' }
      },
      fraud: {
        title: 'Balaa fi qorannoo gowwoomsaa',
        analyze: 'Geejjiba qoradhu',
        quantity: 'Baay’ina dhugaa',
        expectedQuantity: 'Baay’ina eegamu',
        price: 'Gatii dhugaa (yuunitii tokkoof)',
        marketPrice: 'Gatii gabaa (yuunitii tokkoof)',
        review: 'Ilaalcha barbaada',
        blocked: 'Dhowwameera',
        phone: 'Bilbila dhiyeessaa'
      },
      ai: { greeting: 'Maalin si gargaaruu?' }
    }
  }
};

i18n.use(initReactI18next).init({
  resources,
  lng: typeof window === 'undefined' ? 'en' : window.localStorage.getItem('language') || 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  react: { useSuspense: false }
});

export default i18n;
