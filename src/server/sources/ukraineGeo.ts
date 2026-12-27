import { isPointInPolygon, UKRAINE_BORDER_POLYGON } from "../domain/geo.js";

export interface GeoPoint {
  name: string;
  nameUk: string;
  lat: number;
  lon: number;
  oblast?: string;
  type?: "city" | "town" | "border_entry" | "region";
  aliases?: string[];
  isRegion?: boolean;
  isFrontline?: boolean;
}

export const UKRAINE_CITIES: Record<string, GeoPoint> = {
  // Oblast centers and major cities
  kyiv: { name: "Kyiv", nameUk: "Київ", lat: 50.4501, lon: 30.5234, oblast: "Kyiv", aliases: ["київ", "києва", "києву", "києві", "киев", "киева", "киеву", "киеве"] },
  kharkiv: { name: "Kharkiv", nameUk: "Харків", lat: 49.9935, lon: 36.2304, oblast: "Kharkiv", isFrontline: true, aliases: ["харків", "харкова", "харкову", "харьков", "харькова", "харькову"] },
  odesa: { name: "Odesa", nameUk: "Одеса", lat: 46.4825, lon: 30.7233, oblast: "Odesa", aliases: ["одеса", "одесу", "одеси", "одесі", "одесса", "одессу", "одессы"] },
  dnipro: { name: "Dnipro", nameUk: "Дніпро", lat: 48.4647, lon: 35.0462, oblast: "Dnipropetrovsk", aliases: ["дніпро", "дніпра", "дніпру", "днепр", "днепра", "днепру"] },
  zaporizhzhia: { name: "Zaporizhzhia", nameUk: "Запоріжжя", lat: 47.8388, lon: 35.1396, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["запоріжжя", "запоріжжю", "запорожье", "запорожья", "запорожью"] },
  lviv: { name: "Lviv", nameUk: "Львів", lat: 49.8397, lon: 24.0297, oblast: "Lviv", aliases: ["львів", "львова", "львову", "львов", "львова", "львову"] },
  kryvyirih: { name: "Kryvyi Rih", nameUk: "Кривий Ріг", lat: 47.9105, lon: 33.3918, oblast: "Dnipropetrovsk", aliases: ["кривий ріг", "кривого рогу", "кривому рогу", "кривой рог", "кривого рога"] },
  mykolaiv: { name: "Mykolaiv", nameUk: "Миколаїв", lat: 46.975, lon: 31.9946, oblast: "Mykolaiv", aliases: ["миколаїв", "миколаєва", "миколаєву", "николаев", "николаева", "николаеву"] },
  mariupol: { name: "Mariupol", nameUk: "Маріуполь", lat: 47.0951, lon: 37.5494, oblast: "Donetsk", isFrontline: true, aliases: ["маріуполь", "маріуполя", "мариуполь"] },
  luhansk: { name: "Luhansk", nameUk: "Луганськ", lat: 48.574, lon: 39.3078, oblast: "Luhansk", isFrontline: true, aliases: ["луганськ", "луганск"] },
  donetsk: { name: "Donetsk", nameUk: "Донецьк", lat: 48.0159, lon: 37.8029, oblast: "Donetsk", isFrontline: true, aliases: ["донецьк", "донецк"] },
  kherson: { name: "Kherson", nameUk: "Херсон", lat: 46.6354, lon: 32.6169, oblast: "Kherson", isFrontline: true, aliases: ["херсон", "херсона", "херсону"] },
  vinnytsia: { name: "Vinnytsia", nameUk: "Вінниця", lat: 49.2331, lon: 28.4682, oblast: "Vinnytsia", aliases: ["вінниця", "вінницю", "вінниці", "винница", "винницу"] },
  poltava: { name: "Poltava", nameUk: "Полтава", lat: 49.5883, lon: 34.5514, oblast: "Poltava", aliases: ["полтава", "полтаву", "полтави", "полтаве"] },
  chernihiv: { name: "Chernihiv", nameUk: "Чернігів", lat: 51.4982, lon: 31.2893, oblast: "Chernihiv", aliases: ["чернігів", "чернігова", "чернигов", "чернигова"] },
  cherkasy: { name: "Cherkasy", nameUk: "Черкаси", lat: 49.4444, lon: 32.0598, oblast: "Cherkasy", aliases: ["черкаси", "черкас", "черкасам", "черкассы"] },
  zhytomyr: { name: "Zhytomyr", nameUk: "Житомир", lat: 50.2547, lon: 28.6587, oblast: "Zhytomyr", aliases: ["житомир", "житомира", "житомиру"] },
  sumy: { name: "Sumy", nameUk: "Суми", lat: 50.9077, lon: 34.7981, oblast: "Sumy", isFrontline: true, aliases: ["суми", "сумам", "сумах", "сумы", "суммы"] },
  khmelnytskyi: { name: "Khmelnytskyi", nameUk: "Хмельницький", lat: 49.423, lon: 26.9871, oblast: "Khmelnytskyi", aliases: ["хмельницький", "хмельницького", "хмельницкий"] },
  chernivtsi: { name: "Chernivtsi", nameUk: "Чернівці", lat: 48.2917, lon: 25.9352, oblast: "Chernivtsi", aliases: ["чернівці", "чернівців", "черновцы"] },
  rivne: { name: "Rivne", nameUk: "Рівне", lat: 50.6199, lon: 26.2516, oblast: "Rivne", aliases: ["рівне", "рівного", "ровно"] },
  kamianske: { name: "Kamianske", nameUk: "Кам'янське", lat: 48.5144, lon: 34.6152, oblast: "Dnipropetrovsk", aliases: ["кам'янське", "кам'янського", "каменское"] },
  kropyvnytskyi: { name: "Kropyvnytskyi", nameUk: "Кропивницький", lat: 48.5079, lon: 32.2623, oblast: "Kirovohrad", aliases: ["кропивницький", "кропивницького", "кропивницкий"] },
  ivanofrankivsk: { name: "Ivano-Frankivsk", nameUk: "Івано-Франківськ", lat: 48.9226, lon: 24.7111, oblast: "Ivano-Frankivsk", aliases: ["івано-франківськ", "франківськ", "ивано-франковск"] },
  kremenchuk: { name: "Kremenchuk", nameUk: "Кременчук", lat: 49.063, lon: 33.404, oblast: "Poltava", aliases: ["кременчук", "кременчука", "кременчуга"] },
  ternopil: { name: "Ternopil", nameUk: "Тернопіль", lat: 49.5535, lon: 25.5948, oblast: "Ternopil", aliases: ["тернопіль", "тернополя", "тернополь"] },
  lutsk: { name: "Lutsk", nameUk: "Луцьк", lat: 50.7472, lon: 25.3254, oblast: "Volyn", aliases: ["луцьк", "луцька", "луцк"] },
  bila_tserkva: { name: "Bila Tserkva", nameUk: "Біла Церква", lat: 49.7989, lon: 30.1153, oblast: "Kyiv", aliases: ["біла церква", "білої церкви", "белая церковь"] },
  uzhhorod: { name: "Uzhhorod", nameUk: "Ужгород", lat: 48.6208, lon: 22.2879, oblast: "Zakarpattia", aliases: ["ужгород", "ужгорода"] },

  // Key regional & frontline air-defense towns
  nikopol: { name: "Nikopol", nameUk: "Нікополь", lat: 47.5756, lon: 34.3847, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["нікополь", "нікополя", "никополь"] },
  slovyansk: { name: "Slovyansk", nameUk: "Слов'янськ", lat: 48.8532, lon: 37.625, oblast: "Donetsk", isFrontline: true, aliases: ["слов'янськ", "славянск"] },
  kramatorsk: { name: "Kramatorsk", nameUk: "Краматорськ", lat: 48.7389, lon: 37.5844, oblast: "Donetsk", isFrontline: true, aliases: ["краматорськ", "краматорск"] },
  pokrovsk: { name: "Pokrovsk", nameUk: "Покровськ", lat: 48.282, lon: 37.175, oblast: "Donetsk", isFrontline: true, aliases: ["покровськ", "покровск"] },
  dobropillia: { name: "Dobropillia", nameUk: "Добропілля", lat: 48.469, lon: 37.082, oblast: "Donetsk", isFrontline: true, aliases: ["добропілля", "доброполье"] },
  druzhkivka: { name: "Druzhkivka", nameUk: "Дружківка", lat: 48.618, lon: 37.528, oblast: "Donetsk", isFrontline: true, aliases: ["дружківка", "дружковка"] },
  kostiantynivka: { name: "Kostiantynivka", nameUk: "Костянтинівка", lat: 48.528, lon: 37.707, oblast: "Donetsk", isFrontline: true, aliases: ["костянтинівка", "константиновка"] },
  lyman: { name: "Lyman", nameUk: "Лиман", lat: 48.985, lon: 37.805, oblast: "Donetsk", isFrontline: true, aliases: ["лиман", "лимана"] },
  pavlohrad: { name: "Pavlohrad", nameUk: "Павлоград", lat: 48.5299, lon: 35.8711, oblast: "Dnipropetrovsk", aliases: ["павлоград", "павлограда"] },
  konotop: { name: "Konotop", nameUk: "Конотоп", lat: 51.242, lon: 33.2037, oblast: "Sumy", aliases: ["конотоп", "конотопа"] },
  shostka: { name: "Shostka", nameUk: "Шостка", lat: 51.8631, lon: 33.4862, oblast: "Sumy", aliases: ["шостка", "шостку", "шостки"] },
  uman: { name: "Uman", nameUk: "Умань", lat: 48.7484, lon: 30.2218, oblast: "Cherkasy", aliases: ["умань", "умані"] },
  izmail: { name: "Izmail", nameUk: "Ізмаїл", lat: 45.3507, lon: 28.8398, oblast: "Odesa", aliases: ["ізмаїл", "ізмаїла", "измаил"] },
  chornomorsk: { name: "Chornomorsk", nameUk: "Чорноморськ", lat: 46.2996, lon: 30.6558, oblast: "Odesa", aliases: ["чорноморськ", "черноморск"] },
  brovary: { name: "Brovary", nameUk: "Бровари", lat: 50.5113, lon: 30.7901, oblast: "Kyiv", aliases: ["бровари", "броварів", "бровары"] },
  boryspil: { name: "Boryspil", nameUk: "Бориспіль", lat: 50.3544, lon: 30.9554, oblast: "Kyiv", aliases: ["бориспіль", "борисполя", "борисполь"] },
  troieshchyna: { name: "Troieshchyna", nameUk: "Троєщина", lat: 50.514, lon: 30.612, oblast: "Kyiv", aliases: ["троєщина", "троєщину", "троещина", "троещину"] },
  irpin: { name: "Irpin", nameUk: "Ірпінь", lat: 50.5186, lon: 30.2396, oblast: "Kyiv", aliases: ["ірпінь", "ірпеня", "ирпень"] },
  starokostiantyniv: { name: "Starokostiantyniv", nameUk: "Старокостянтинів", lat: 49.7562, lon: 27.2212, oblast: "Khmelnytskyi", aliases: ["старокостянтинів", "староконстантинов"] },
  myrhorod: { name: "Myrhorod", nameUk: "Миргород", lat: 49.967, lon: 33.6074, oblast: "Poltava", aliases: ["миргород", "миргорода"] },
  pryluky: { name: "Pryluky", nameUk: "Прилуки", lat: 50.5908, lon: 32.3874, oblast: "Chernihiv", aliases: ["прилуки", "прилук"] },
  nizhyn: { name: "Nizhyn", nameUk: "Ніжин", lat: 51.0483, lon: 31.8864, oblast: "Chernihiv", aliases: ["ніжин", "ніжина", "нежин"] },
  korosten: { name: "Korosten", nameUk: "Коростень", lat: 50.9507, lon: 28.6473, oblast: "Zhytomyr", aliases: ["коростень", "коростеня"] },
  berdychiv: { name: "Berdychiv", nameUk: "Бердичів", lat: 49.8937, lon: 28.5878, oblast: "Zhytomyr", aliases: ["бердичів", "бердичева", "бердичев"] },
  ochakiv: { name: "Ochakiv", nameUk: "Очаків", lat: 46.6139, lon: 31.5492, oblast: "Mykolaiv", isFrontline: true, aliases: ["очаків", "очакова", "очаков"] },
  voznesensk: { name: "Voznesensk", nameUk: "Вознесенськ", lat: 47.5628, lon: 31.3323, oblast: "Mykolaiv", aliases: ["вознесенськ", "вознесенська", "вознесенск"] },
  berezanka: { name: "Berezanka", nameUk: "Березанка", lat: 46.854, lon: 31.389, oblast: "Mykolaiv", aliases: ["березанка", "березанку", "березанки"] },
  snihurivka: { name: "Snihurivka", nameUk: "Снігурівка", lat: 47.071, lon: 32.805, oblast: "Mykolaiv", isFrontline: true, aliases: ["снігурівка", "снігурівку", "снегиревка"] },
  bashtanka: { name: "Bashtanka", nameUk: "Баштанка", lat: 47.405, lon: 32.439, oblast: "Mykolaiv", aliases: ["баштанка", "баштанку"] },
  shepetivka: { name: "Shepetivka", nameUk: "Шепетівка", lat: 50.1834, lon: 27.0617, oblast: "Khmelnytskyi", aliases: ["шепетівка", "шепетівку", "шепетовка"] },

  // Kharkiv frontline & raion towns (tlknewsua / kpszsu)
  chuhuiv: { name: "Chuhuiv", nameUk: "Чугуїв", lat: 49.8356, lon: 36.6853, oblast: "Kharkiv", isFrontline: true, aliases: ["чугуїв", "чугуєва", "чугуев"] },
  izium: { name: "Izium", nameUk: "Ізюм", lat: 49.1927, lon: 37.2847, oblast: "Kharkiv", isFrontline: true, aliases: ["ізюм", "ізюма", "изюм"] },
  kupiansk: { name: "Kupiansk", nameUk: "Куп'янськ", lat: 49.7126, lon: 37.6186, oblast: "Kharkiv", isFrontline: true, aliases: ["куп'янськ", "куп'янська", "купянск", "купянска"] },
  derhachi: { name: "Derhachi", nameUk: "Дергачі", lat: 50.111, lon: 36.119, oblast: "Kharkiv", isFrontline: true, aliases: ["дергачі", "дергачів", "дергачи", "дергачей"] },
  shevchenkove: { name: "Shevchenkove", nameUk: "Шевченкове", lat: 49.696, lon: 37.177, oblast: "Kharkiv", isFrontline: true, aliases: ["шевченкове", "шевченково", "шевченкового"] },
  vilshany: { name: "Vilshany", nameUk: "Вільшани", lat: 50.056, lon: 35.887, oblast: "Kharkiv", isFrontline: true, aliases: ["вільшани", "ольшаны"] },
  peresichne: { name: "Peresichne", nameUk: "Пересічне", lat: 50.023, lon: 35.973, oblast: "Kharkiv", isFrontline: true, aliases: ["пересічне", "пересечное"] },
  chornohlazivka: { name: "Chornohlazivka", nameUk: "Чорноглазівка", lat: 50.194, lon: 35.847, oblast: "Kharkiv", isFrontline: true, aliases: ["чорноглазівка", "чорноглазівку", "черноглазовка", "черноглазовку"] },
  zolochiv: { name: "Zolochiv", nameUk: "Золочів", lat: 50.281, lon: 35.979, oblast: "Kharkiv", isFrontline: true, aliases: ["золочів", "золочев"] },
  lozova: { name: "Lozova", nameUk: "Лозова", lat: 48.889, lon: 36.318, oblast: "Kharkiv", aliases: ["лозова", "лозову", "лозовая"] },
  balakliia: { name: "Balakliia", nameUk: "Балаклія", lat: 49.458, lon: 36.858, oblast: "Kharkiv", isFrontline: true, aliases: ["балаклія", "балаклію", "балаклея"] },
  bohodukhiv: { name: "Bohodukhiv", nameUk: "Богодухів", lat: 50.163, lon: 35.524, oblast: "Kharkiv", isFrontline: true, aliases: ["богодухів", "богодухов"] },
  vovchansk: { name: "Vovchansk", nameUk: "Вовчанськ", lat: 50.288, lon: 36.942, oblast: "Kharkiv", isFrontline: true, aliases: ["вовчанськ", "волчанск"] },
  orilka: { name: "Orilka", nameUk: "Орілька", lat: 48.969, lon: 36.026, oblast: "Kharkiv", aliases: ["орілька", "орільку", "орелька"] },
  zachepylivka: { name: "Zachepylivka", nameUk: "Зачепилівка", lat: 49.193, lon: 35.242, oblast: "Kharkiv", aliases: ["зачепилівка", "зачепилівку", "зачепиловка"] },
  barvinkove: { name: "Barvinkove", nameUk: "Барвінкове", lat: 48.905, lon: 37.022, oblast: "Kharkiv", isFrontline: true, aliases: ["барвінкове", "барвенково"] },
  krasnopavlivka: { name: "Krasnopavlivka", nameUk: "Краснопавлівка", lat: 49.138, lon: 36.326, oblast: "Kharkiv", aliases: ["краснопавлівка", "краснопавлівку", "краснопавловка"] },
  orativ: { name: "Orativ", nameUk: "Оратів", lat: 49.188, lon: 29.527, oblast: "Vinnytsia", aliases: ["оратів", "оратова", "оратов"] },
  lypovets: { name: "Lypovets", nameUk: "Липовець", lat: 49.217, lon: 29.055, oblast: "Vinnytsia", aliases: ["липовець", "липовця", "липовец"] },
  teplyk: { name: "Teplyk", nameUk: "Теплик", lat: 48.662, lon: 29.746, oblast: "Vinnytsia", aliases: ["теплик", "теплика"] },
  haivoron: { name: "Haivoron", nameUk: "Гайворон", lat: 48.340, lon: 29.866, oblast: "Kirovohrad", aliases: ["гайворон", "гайворона"] },
  borova: { name: "Borova", nameUk: "Борова", lat: 49.376, lon: 37.622, oblast: "Kharkiv", isFrontline: true, aliases: ["борова", "борову"] },
  khotimlia: { name: "Khotimlia", nameUk: "Хотімля", lat: 50.017, lon: 36.875, oblast: "Kharkiv", isFrontline: true, aliases: ["хотімля", "хотімлю", "хотомля"] },

  // Dnipropetrovsk & Kirovohrad tactical towns
  lozuvatka: { name: "Lozuvatka", nameUk: "Лозуватка", lat: 48.054, lon: 33.289, oblast: "Dnipropetrovsk", aliases: ["лозуватка", "лозуватку"] },
  piatykhatky: { name: "Piatykhatky", nameUk: "П'ятихатки", lat: 48.414, lon: 33.702, oblast: "Dnipropetrovsk", aliases: ["п'ятихатки", "пятихатки", "пʼятихатки"] },
  vasylkivka: { name: "Vasylkivka", nameUk: "Васильківка", lat: 48.204, lon: 36.021, oblast: "Dnipropetrovsk", aliases: ["васильківка", "васильківку", "васильковка"] },
  marhanets: { name: "Marhanets", nameUk: "Марганець", lat: 47.645, lon: 34.604, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["марганець", "марганця", "марганец"] },
  pidhorodne: { name: "Pidhorodne", nameUk: "Підгороднє", lat: 48.575, lon: 35.107, oblast: "Dnipropetrovsk", aliases: ["підгороднє", "подгородное"] },
  yuriivka: { name: "Yuriivka", nameUk: "Юріївка", lat: 48.738, lon: 36.017, oblast: "Dnipropetrovsk", aliases: ["юріївка", "юріївку", "юрьевка"] },
  slavhorod: { name: "Slavhorod", nameUk: "Славгород", lat: 48.299, lon: 35.512, oblast: "Dnipropetrovsk", aliases: ["славгород", "славгорода"] },
  vilnohirsk: { name: "Vilnohirsk", nameUk: "Вільногірськ", lat: 48.478, lon: 34.028, oblast: "Dnipropetrovsk", aliases: ["вільногірськ", "вольногорск"] },
  samar: { name: "Samar", nameUk: "Самар", lat: 48.634, lon: 35.228, oblast: "Dnipropetrovsk", aliases: ["на самар", "самар", "новомосковськ", "новомосковск"] },
  synelnykove: { name: "Synelnykove", nameUk: "Синельникове", lat: 48.324, lon: 35.518, oblast: "Dnipropetrovsk", aliases: ["синельникове", "синельниково"] },
  apostolove: { name: "Apostolove", nameUk: "Апостолове", lat: 47.659, lon: 33.717, oblast: "Dnipropetrovsk", aliases: ["апостолове", "апостолово"] },
  mezhova: { name: "Mezhova", nameUk: "Межова", lat: 48.255, lon: 36.736, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["межова", "межову"] },
  dolynska: { name: "Dolynska", nameUk: "Долинська", lat: 48.111, lon: 32.765, oblast: "Kirovohrad", aliases: ["долинська", "долинську", "долинская"] },
  oleksandriia: { name: "Oleksandriia", nameUk: "Олександрія", lat: 48.670, lon: 33.116, oblast: "Kirovohrad", aliases: ["олександрія", "олександрію", "александрия"] },
  svitlovodsk: { name: "Svitlovodsk", nameUk: "Світловодськ", lat: 49.049, lon: 33.229, oblast: "Kirovohrad", aliases: ["світловодськ", "светловодск"] },
  znamianka: { name: "Znamianka", nameUk: "Знам'янка", lat: 48.712, lon: 32.673, oblast: "Kirovohrad", aliases: ["знам'янка", "знам'янку", "знаменка"] },

  // Poltava, Chernihiv, Zhytomyr, Kyiv, Rivne, Zaporizhzhia, Cherkasy, Vinnytsia, Odesa towns
  khorol: { name: "Khorol", nameUk: "Хорол", lat: 49.786, lon: 33.268, oblast: "Poltava", aliases: ["хорол", "хорола"] },
  kozelschyna: { name: "Kozelschyna", nameUk: "Козельщина", lat: 49.217, lon: 33.841, oblast: "Poltava", aliases: ["козельщина", "козельщину"] },
  kobeliaky: { name: "Kobeliaky", nameUk: "Кобеляки", lat: 49.141, lon: 34.197, oblast: "Poltava", aliases: ["кобеляки", "кобеляк"] },
  reshetylivka: { name: "Reshetylivka", nameUk: "Решетилівка", lat: 49.566, lon: 34.069, oblast: "Poltava", aliases: ["решетилівка", "решетилівку", "решетиловка"] },
  lubny: { name: "Lubny", nameUk: "Лубни", lat: 50.017, lon: 32.985, oblast: "Poltava", aliases: ["лубни", "лубен", "лубны"] },
  pyriatyn: { name: "Pyriatyn", nameUk: "Пирятин", lat: 50.245, lon: 32.508, oblast: "Poltava", aliases: ["пирятин", "пирятина"] },
  ovruch: { name: "Ovruch", nameUk: "Овруч", lat: 51.322, lon: 28.802, oblast: "Zhytomyr", aliases: ["овруч", "овруча"] },
  holovyne: { name: "Holovyne", nameUk: "Головине", lat: 50.470, lon: 28.842, oblast: "Zhytomyr", aliases: ["головине", "головино"] },
  potiivka: { name: "Potiivka", nameUk: "Потіївка", lat: 50.619, lon: 28.972, oblast: "Zhytomyr", aliases: ["потіївка", "потіївку"] },
  brusyliv: { name: "Brusyliv", nameUk: "Брусилів", lat: 50.285, lon: 29.524, oblast: "Zhytomyr", aliases: ["брусилів", "брусилова", "брусилов"] },
  malyn: { name: "Malyn", nameUk: "Малін", lat: 50.768, lon: 29.240, oblast: "Zhytomyr", aliases: ["малін", "малин"] },
  radomyshl: { name: "Radomyshl", nameUk: "Радомишль", lat: 50.493, lon: 29.231, oblast: "Zhytomyr", aliases: ["радомишль"] },
  zvyahel: { name: "Zvyahel", nameUk: "Звягель", lat: 50.583, lon: 27.633, oblast: "Zhytomyr", aliases: ["звягель"] },
  olevsk: { name: "Olevsk", nameUk: "Олевськ", lat: 51.225, lon: 27.649, oblast: "Zhytomyr", aliases: ["олевськ", "олевск"] },
  sarny: { name: "Sarny", nameUk: "Сарни", lat: 51.338, lon: 26.602, oblast: "Rivne", aliases: ["сарни", "сарны"] },
  varash: { name: "Varash", nameUk: "Вараш", lat: 51.343, lon: 25.852, oblast: "Rivne", aliases: ["вараш"] },
  dubno: { name: "Dubno", nameUk: "Дубно", lat: 50.419, lon: 25.736, oblast: "Rivne", aliases: ["дубно"] },
  slavutych: { name: "Slavutych", nameUk: "Славутич", lat: 51.520, lon: 30.757, oblast: "Chernihiv", aliases: ["славутич", "славутича"] },
  horodnia: { name: "Horodnia", nameUk: "Городня", lat: 51.891, lon: 31.594, oblast: "Chernihiv", aliases: ["городня", "городню", "городни"] },
  berezna: { name: "Berezna", nameUk: "Березна", lat: 51.572, lon: 31.785, oblast: "Chernihiv", aliases: ["березна", "березну"] },
  horodnya_bakhmach: { name: "Bakhmach", nameUk: "Бахмач", lat: 51.181, lon: 32.828, oblast: "Chernihiv", aliases: ["бахмач", "бахмача"] },
  chornobyl: { name: "Chornobyl", nameUk: "Чорнобиль", lat: 51.276, lon: 30.222, oblast: "Kyiv", aliases: ["чорнобиль", "чорнобиля", "чернобыль"] },
  chaes: { name: "ChAES", nameUk: "ЧАЕС", lat: 51.389, lon: 30.099, oblast: "Kyiv", aliases: ["чаес", "чорнобильської аес"] },
  krasiatychi: { name: "Krasiatychi", nameUk: "Красятичі", lat: 51.076, lon: 29.634, oblast: "Kyiv", aliases: ["красятичі", "красятич"] },
  skvyra: { name: "Skvyra", nameUk: "Сквира", lat: 49.732, lon: 29.664, oblast: "Kyiv", aliases: ["сквира", "сквиру"] },
  vasylkiv: { name: "Vasylkiv", nameUk: "Васильків", lat: 50.179, lon: 30.317, oblast: "Kyiv", aliases: ["васильків", "васильков"] },
  obukhiv: { name: "Obukhiv", nameUk: "Обухів", lat: 50.125, lon: 30.630, oblast: "Kyiv", aliases: ["обухів", "обухов"] },
  fastiv: { name: "Fastiv", nameUk: "Фастів", lat: 50.078, lon: 29.919, oblast: "Kyiv", aliases: ["фастів", "фастов"] },
  hostomel: { name: "Hostomel", nameUk: "Гостомель", lat: 50.569, lon: 30.265, oblast: "Kyiv", aliases: ["гостомель", "гостомеля"] },
  dymer: { name: "Dymer", nameUk: "Димер", lat: 50.781, lon: 30.309, oblast: "Kyiv", aliases: ["димер", "дымер"] },
  vyshhorod: { name: "Vyshhorod", nameUk: "Вишгород", lat: 50.584, lon: 30.490, oblast: "Kyiv", aliases: ["вишгород", "вышгород"] },
  bucha: { name: "Bucha", nameUk: "Буча", lat: 50.548, lon: 30.221, oblast: "Kyiv", aliases: ["буча", "бучу"] },
  makariv: { name: "Makariv", nameUk: "Макарів", lat: 50.463, lon: 29.813, oblast: "Kyiv", aliases: ["макарів", "макаров"] },
  piskivka: { name: "Piskivka", nameUk: "Пісківка", lat: 50.707, lon: 29.595, oblast: "Kyiv", aliases: ["пісківка", "пісківку", "песковка"] },
  mayaky: { name: "Mayaky", nameUk: "Маяки", lat: 46.415, lon: 30.274, oblast: "Odesa", aliases: ["маяки"] },
  zakharivka: { name: "Zakharivka", nameUk: "Захарівка", lat: 47.332, lon: 29.756, oblast: "Odesa", aliases: ["захарівка", "захарівку", "захаровка"] },
  bilhorod_dnistrovskyi: { name: "Bilhorod-Dnistrovskyi", nameUk: "Білгород-Дністровський", lat: 46.192, lon: 30.344, oblast: "Odesa", aliases: ["білгород-дністровський", "белгород-днестровский"] },
  yuzhne: { name: "Pivdenne", nameUk: "Південне", lat: 46.622, lon: 31.101, oblast: "Odesa", aliases: ["південне", "южне"] },
  podilsk: { name: "Podilsk", nameUk: "Подільськ", lat: 47.742, lon: 29.534, oblast: "Odesa", aliases: ["подільськ", "подольск"] },
  zvenyhorodka: { name: "Zvenyhorodka", nameUk: "Звенигородка", lat: 49.071, lon: 30.967, oblast: "Cherkasy", aliases: ["звенигородка", "звенигородки"] },
  smila: { name: "Smila", nameUk: "Сміла", lat: 49.219, lon: 31.873, oblast: "Cherkasy", aliases: ["сміла", "смілу", "смела"] },
  zolotonosha: { name: "Zolotonosha", nameUk: "Золотоноша", lat: 49.670, lon: 32.040, oblast: "Cherkasy", aliases: ["золотоноша", "золотоношу"] },
  kaniv: { name: "Kaniv", nameUk: "Канів", lat: 49.753, lon: 31.460, oblast: "Cherkasy", aliases: ["канів", "канев"] },
  korsun: { name: "Korsun", nameUk: "Корсунь", lat: 49.428, lon: 31.280, oblast: "Cherkasy", aliases: ["корсунь"] },
  okhtyrka: { name: "Okhtyrka", nameUk: "Охтирка", lat: 50.311, lon: 34.898, oblast: "Sumy", isFrontline: true, aliases: ["охтирка", "охтирку", "ахтырка"] },
  romny: { name: "Romny", nameUk: "Ромни", lat: 50.748, lon: 33.475, oblast: "Sumy", aliases: ["ромни", "ромны"] },
  hlukhiv: { name: "Hlukhiv", nameUk: "Глухів", lat: 51.677, lon: 33.916, oblast: "Sumy", isFrontline: true, aliases: ["глухів", "глухов"] },
  lebedyn: { name: "Lebedyn", nameUk: "Лебедин", lat: 50.582, lon: 34.481, oblast: "Sumy", aliases: ["лебедин"] },
  kovel: { name: "Kovel", nameUk: "Ковель", lat: 51.217, lon: 24.717, oblast: "Volyn", aliases: ["ковель"] },
  volodymyr: { name: "Volodymyr", nameUk: "Володимир", lat: 50.852, lon: 24.322, oblast: "Volyn", aliases: ["володимир"] },
  netishyn: { name: "Netishyn", nameUk: "Нетішин", lat: 50.334, lon: 26.650, oblast: "Khmelnytskyi", aliases: ["нетішин", "нетешин"] },
  slavuta: { name: "Slavuta", nameUk: "Славута", lat: 50.299, lon: 26.868, oblast: "Khmelnytskyi", aliases: ["славута", "славуту"] },
  ladyzhyn: { name: "Ladyzhyn", nameUk: "Ладижин", lat: 48.692, lon: 29.243, oblast: "Vinnytsia", aliases: ["ладижин", "ладыжин"] },
  zhmerynka: { name: "Zhmerynka", nameUk: "Жмеринка", lat: 49.037, lon: 28.109, oblast: "Vinnytsia", aliases: ["жмеринка", "жмеринку"] },
  koziatyn: { name: "Koziatyn", nameUk: "Козятин", lat: 49.718, lon: 28.835, oblast: "Vinnytsia", aliases: ["козятин", "казатин"] },
  haisyn: { name: "Haisyn", nameUk: "Гайсин", lat: 48.810, lon: 29.387, oblast: "Vinnytsia", aliases: ["гайсин"] },
  mohyliv_podilskyi: { name: "Mohyliv-Podilskyi", nameUk: "Могилів-Подільський", lat: 48.455, lon: 27.797, oblast: "Vinnytsia", aliases: ["могилів-подільський", "могилев-подольский"] },
  vilniansk: { name: "Vilniansk", nameUk: "Вільнянськ", lat: 47.943, lon: 35.432, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["вільнянськ", "вольнянск"] },
  orikhiv: { name: "Orikhiv", nameUk: "Оріхів", lat: 47.568, lon: 35.786, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["оріхів", "орехов"] },
  huliaipole: { name: "Huliaipole", nameUk: "Гуляйполе", lat: 47.662, lon: 36.258, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["гуляйполе"] },
  novomykolaivka: { name: "Novomykolaivka", nameUk: "Новомиколаївка", lat: 47.977, lon: 35.910, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["новомиколаївка", "новомиколаївку", "новониколаевка"] },
  komyshuvakha: { name: "Komyshuvakha", nameUk: "Комишуваха", lat: 47.716, lon: 35.515, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["комишуваха", "комишуваху", "камышеваха"] },
  stepnohirsk: { name: "Stepnohirsk", nameUk: "Степногірськ", lat: 47.589, lon: 35.360, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["степногірськ", "степногорск"] },
  kazanka: { name: "Kazanka", nameUk: "Казанка", lat: 47.840, lon: 32.828, oblast: "Mykolaiv", aliases: ["казанка", "казанку", "казанки"] },
  novyi_buh: { name: "Novyi Buh", nameUk: "Новий Буг", lat: 47.685, lon: 32.515, oblast: "Mykolaiv", aliases: ["новий буг", "нового бугу"] },
  veselynove: { name: "Veselynove", nameUk: "Веселинове", lat: 47.358, lon: 31.236, oblast: "Mykolaiv", aliases: ["веселинове", "веселиново"] },
  domanivka: { name: "Domanivka", nameUk: "Доманівка", lat: 47.628, lon: 30.985, oblast: "Mykolaiv", aliases: ["доманівка", "доманівку"] },
  yelanets: { name: "Yelanets", nameUk: "Єланець", lat: 47.698, lon: 31.855, oblast: "Mykolaiv", aliases: ["єланець", "єланця"] },
  shyroke: { name: "Shyroke", nameUk: "Широке", lat: 47.690, lon: 33.260, oblast: "Dnipropetrovsk", aliases: ["широке", "широкого"] },
  sofiivka: { name: "Sofiivka", nameUk: "Софіївка", lat: 48.055, lon: 33.868, oblast: "Dnipropetrovsk", aliases: ["софіївка", "софіївку", "софиевка"] },
  pokrovske: { name: "Pokrovske", nameUk: "Покровське", lat: 47.982, lon: 36.235, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["покровське", "покровського"] },
  mahdalynivka: { name: "Mahdalynivka", nameUk: "Магдалинівка", lat: 48.920, lon: 34.918, oblast: "Dnipropetrovsk", aliases: ["магдалинівка", "магдалинівку"] },
  pereshchepyne: { name: "Pereshchepyne", nameUk: "Перещепине", lat: 49.013, lon: 35.365, oblast: "Dnipropetrovsk", aliases: ["перещепине", "перещепино"] },
  pervomaisk: { name: "Pervomaisk", nameUk: "Первомайськ", lat: 48.044, lon: 30.850, oblast: "Mykolaiv", aliases: ["первомайськ", "первомайск"] },
  yuzhnoukrainsk: { name: "Yuzhnoukrainsk", nameUk: "Южноукраїнськ", lat: 47.822, lon: 31.176, oblast: "Mykolaiv", aliases: ["южноукраїнськ", "південноукраїнськ", "южноукраинск"] },
  liubotyn: { name: "Liubotyn", nameUk: "Люботин", lat: 49.948, lon: 35.932, oblast: "Kharkiv", isFrontline: true, aliases: ["люботин", "люботина", "люботину"] },
  bilenke: { name: "Bilenke", nameUk: "Біленьке", lat: 47.624, lon: 35.041, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["біленьке", "біленького", "беленькое"] },
  tavriiske: { name: "Tavriiske", nameUk: "Таврійське", lat: 47.648, lon: 35.721, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["таврійське", "таврійського", "таврийское"] },
  zelenodolsk: { name: "Zelenodolsk", nameUk: "Зеленодольськ", lat: 47.564, lon: 33.647, oblast: "Dnipropetrovsk", aliases: ["зеленодольськ", "зеленодольська", "зеленодольск"] },
  obolon: { name: "Obolon (Kyiv)", nameUk: "Оболонь", lat: 50.501, lon: 30.498, oblast: "Kyiv", aliases: ["оболонь", "оболоні", "оболони"] },
  desnianskyi: { name: "Desnianskyi (Kyiv)", nameUk: "Деснянський р-н", lat: 50.517, lon: 30.618, oblast: "Kyiv", aliases: ["деснянський", "деснянського", "деснянского", "деснянська тец", "деснянську тец"] },

  // Expanded high-precision coverage across all Ukrainian oblasts, frontline, & Black Sea approaches
  black_sea: { name: "Black Sea Approach", nameUk: "Чорне море", lat: 46.150, lon: 31.050, oblast: "Odesa", aliases: ["чорне море", "чорного моря", "чорним морем", "черное море", "черного моря", "з моря", "акваторія"] },
  zatoka: { name: "Zatoka", nameUk: "Затока", lat: 46.071, lon: 30.461, oblast: "Odesa", aliases: ["затока", "затоку", "затоки"] },
  koblevo: { name: "Koblevo", nameUk: "Коблеве", lat: 46.631, lon: 31.186, oblast: "Mykolaiv", aliases: ["коблеве", "коблево"] },
  kiliia: { name: "Kiliia", nameUk: "Кілія", lat: 45.455, lon: 29.263, oblast: "Odesa", aliases: ["кілія", "кілію", "килия"] },
  reni: { name: "Reni", nameUk: "Рені", lat: 45.457, lon: 28.271, oblast: "Odesa", aliases: ["рені", "рени"] },
  vylkove: { name: "Vylkove", nameUk: "Вилкове", lat: 45.399, lon: 29.593, oblast: "Odesa", aliases: ["вилкове", "вилково"] },
  bolhrad: { name: "Bolhrad", nameUk: "Болград", lat: 45.677, lon: 28.613, oblast: "Odesa", aliases: ["болград", "болграда"] },
  artsyz: { name: "Artsyz", nameUk: "Арциз", lat: 45.992, lon: 29.431, oblast: "Odesa", aliases: ["арциз", "арциза"] },
  tatarbunary: { name: "Tatarbunary", nameUk: "Татарбунари", lat: 45.847, lon: 29.615, oblast: "Odesa", aliases: ["татарбунари", "татарбунары"] },
  serhiivka: { name: "Serhiivka", nameUk: "Сергіївка", lat: 46.026, lon: 30.369, oblast: "Odesa", aliases: ["сергіївка", "сергіївку", "сергіївки"] },
  rybakivka: { name: "Rybakivka", nameUk: "Рибаківка", lat: 46.617, lon: 31.351, oblast: "Mykolaiv", aliases: ["рибаківка", "рибаківку", "рибаківці"] },
  artsiz: { name: "Artsyz", nameUk: "Арциз", lat: 45.995, lon: 29.431, oblast: "Odesa", aliases: ["арциз", "арциза", "арцизі"] },
  ovidiopol: { name: "Ovidiopol", nameUk: "Овідіополь", lat: 46.246, lon: 30.440, oblast: "Odesa", aliases: ["овідіополь", "овидиополь"] },
  rozdilna: { name: "Rozdilna", nameUk: "Роздільна", lat: 46.849, lon: 30.077, oblast: "Odesa", aliases: ["роздільна", "роздільну", "раздельная", "роздільнянський район"] },
  berezivka_od: { name: "Berezivka", nameUk: "Березівка", lat: 47.204, lon: 30.916, oblast: "Odesa", aliases: ["березівка", "березівку", "березівський район"] },
  vasylivka_zp: { name: "Vasylivka", nameUk: "Василівка", lat: 47.441, lon: 35.274, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["василівка", "василівський район"] },
  polohy: { name: "Polohy", nameUk: "Пологи", lat: 47.479, lon: 36.253, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["пологи", "пологівський район"] },
  volnovakha: { name: "Volnovakha", nameUk: "Волноваха", lat: 47.596, lon: 37.499, oblast: "Donetsk", isFrontline: true, aliases: ["волноваха", "волноваський район"] },
  chervonohryhorivka: { name: "Chervonohryhorivka", nameUk: "Червоногригорівка", lat: 47.625, lon: 34.536, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["червоногригорівка", "червоногригорівська територіальна громада"] },
  trostianets_sumy: { name: "Trostianets", nameUk: "Тростянець", lat: 50.481, lon: 34.965, oblast: "Sumy", isFrontline: true, aliases: ["тростянець", "тростянця", "тростянец"] },
  krolevets: { name: "Krolevets", nameUk: "Кролевець", lat: 51.552, lon: 33.376, oblast: "Sumy", aliases: ["кролевець", "кролевця", "кролевец"] },
  bilopillia: { name: "Bilopillia", nameUk: "Білопілля", lat: 51.147, lon: 34.303, oblast: "Sumy", isFrontline: true, aliases: ["білопілля", "белополье"] },
  vorozhba: { name: "Vorozhba", nameUk: "Ворожба", lat: 51.174, lon: 34.221, oblast: "Sumy", isFrontline: true, aliases: ["ворожба", "ворожбу"] },
  krasnopillia: { name: "Krasnopillia", nameUk: "Краснопілля", lat: 50.771, lon: 35.263, oblast: "Sumy", isFrontline: true, aliases: ["краснопілля", "краснополье"] },
  velyka_pysarivka: { name: "Velyka Pysarivka", nameUk: "Велика Писарівка", lat: 50.422, lon: 35.483, oblast: "Sumy", isFrontline: true, aliases: ["велика писарівка", "велику писарівку"] },
  khotin: { name: "Khotin", nameUk: "Хотінь", lat: 51.077, lon: 34.777, oblast: "Sumy", isFrontline: true, aliases: ["хотінь", "хотень"] },
  novhorod_siverskyi: { name: "Novhorod-Siverskyi", nameUk: "Новгород-Сіверський", lat: 52.008, lon: 33.274, oblast: "Chernihiv", isFrontline: true, aliases: ["новгород-сіверський", "новгород-северский"] },
  koriukivka: { name: "Koriukivka", nameUk: "Корюківка", lat: 51.773, lon: 32.251, oblast: "Chernihiv", aliases: ["корюківка", "корюківку", "корюковка"] },
  mena: { name: "Mena", nameUk: "Мена", lat: 51.522, lon: 32.216, oblast: "Chernihiv", aliases: ["мена", "мену"] },
  borzna: { name: "Borzna", nameUk: "Борзна", lat: 51.255, lon: 32.426, oblast: "Chernihiv", aliases: ["борзна", "борзну"] },
  bobrovytsia: { name: "Bobrovytsia", nameUk: "Бобровиця", lat: 50.746, lon: 31.387, oblast: "Chernihiv", aliases: ["бобровиця", "бобровицю", "бобровица"] },
  kozelets: { name: "Kozelets", nameUk: "Козелець", lat: 50.912, lon: 31.116, oblast: "Chernihiv", aliases: ["козелець", "козельця", "козелец"] },
  oster: { name: "Oster", nameUk: "Остер", lat: 50.950, lon: 30.882, oblast: "Chernihiv", aliases: ["остер", "остра"] },
  semenivka_ch: { name: "Semenivka", nameUk: "Семенівка", lat: 52.178, lon: 32.581, oblast: "Chernihiv", isFrontline: true, aliases: ["семенівка", "семенівку", "семеновка"] },
  snovsk: { name: "Snovsk", nameUk: "Сновськ", lat: 51.821, lon: 31.949, oblast: "Chernihiv", isFrontline: true, aliases: ["сновськ", "сновск"] },
  borodianka: { name: "Borodianka", nameUk: "Бородянка", lat: 50.644, lon: 29.932, oblast: "Kyiv", aliases: ["бородянка", "бородянку"] },
  ivankiv: { name: "Ivankiv", nameUk: "Іванків", lat: 50.934, lon: 29.901, oblast: "Kyiv", aliases: ["іванків", "іванкова", "иванков"] },
  pereiaslav: { name: "Pereiaslav", nameUk: "Переяслав", lat: 50.072, lon: 31.448, oblast: "Kyiv", aliases: ["переяслав", "переяслава"] },
  yahotyn: { name: "Yahotyn", nameUk: "Яготин", lat: 50.258, lon: 31.782, oblast: "Kyiv", aliases: ["яготин", "яготина"] },
  kaharlyk: { name: "Kaharlyk", nameUk: "Кагарлик", lat: 49.863, lon: 30.822, oblast: "Kyiv", aliases: ["кагарлик", "кагарлика"] },
  myronivka: { name: "Myronivka", nameUk: "Миронівка", lat: 49.662, lon: 30.985, oblast: "Kyiv", aliases: ["миронівка", "миронівку", "мироновка"] },
  bohuslav: { name: "Bohuslav", nameUk: "Богуслав", lat: 49.547, lon: 30.878, oblast: "Kyiv", aliases: ["богуслав", "богуслава"] },
  trypillia: { name: "Trypillia", nameUk: "Трипілля", lat: 50.114, lon: 30.770, oblast: "Kyiv", aliases: ["трипілля", "трипільська тес", "триполье"] },
  ukrainka: { name: "Ukrainka", nameUk: "Українка", lat: 50.149, lon: 30.742, oblast: "Kyiv", aliases: ["українка", "українку"] },
  vyshneve: { name: "Vyshneve", nameUk: "Вишневе", lat: 50.388, lon: 30.369, oblast: "Kyiv", aliases: ["вишневе", "вишневое"] },
  boiarka: { name: "Boiarka", nameUk: "Боярка", lat: 50.329, lon: 30.295, oblast: "Kyiv", aliases: ["боярка", "боярку"] },
  shpola: { name: "Shpola", nameUk: "Шпола", lat: 49.007, lon: 31.396, oblast: "Cherkasy", aliases: ["шпола", "шполу"] },
  zhashkiv: { name: "Zhashkiv", nameUk: "Жашків", lat: 49.245, lon: 30.109, oblast: "Cherkasy", aliases: ["жашків", "жашкова", "жашков"] },
  talne: { name: "Talne", nameUk: "Тальне", lat: 48.888, lon: 30.703, oblast: "Cherkasy", aliases: ["тальне", "тального"] },
  chyhyryn: { name: "Chyhyryn", nameUk: "Чигирин", lat: 49.077, lon: 32.656, oblast: "Cherkasy", aliases: ["чигирин", "чигирина"] },
  hadiach: { name: "Hadiach", nameUk: "Гадяч", lat: 50.367, lon: 33.989, oblast: "Poltava", aliases: ["гадяч", "гадяча"] },
  zinkiv: { name: "Zinkiv", nameUk: "Зіньків", lat: 50.207, lon: 34.364, oblast: "Poltava", aliases: ["зіньків", "зиньков"] },
  karlivka: { name: "Karlivka", nameUk: "Карлівка", lat: 49.455, lon: 35.131, oblast: "Poltava", aliases: ["карлівка", "карлівку", "карловка"] },
  lokhvytsia: { name: "Lokhvytsia", nameUk: "Лохвиця", lat: 50.358, lon: 33.266, oblast: "Poltava", aliases: ["лохвиця", "лохвицю", "лохвица"] },
  hrebinka: { name: "Hrebinka", nameUk: "Гребінка", lat: 50.115, lon: 32.432, oblast: "Poltava", aliases: ["гребінка", "гребінку", "гребенка"] },
  hlobyne: { name: "Hlobyne", nameUk: "Глобине", lat: 49.391, lon: 33.255, oblast: "Poltava", aliases: ["глобине", "глобино"] },
  horishni_plavni: { name: "Horishni Plavni", nameUk: "Горішні Плавні", lat: 49.017, lon: 33.658, oblast: "Poltava", aliases: ["горішні плавні", "горишние плавни"] },
  khmilnyk: { name: "Khmilnyk", nameUk: "Хмільник", lat: 49.556, lon: 27.957, oblast: "Vinnytsia", aliases: ["хмільник", "хмельник"] },
  kalynivka: { name: "Kalynivka", nameUk: "Калинівка", lat: 49.447, lon: 28.523, oblast: "Vinnytsia", aliases: ["калинівка", "калинівку", "калиновка"] },
  tulchyn: { name: "Tulchyn", nameUk: "Тульчин", lat: 48.674, lon: 28.849, oblast: "Vinnytsia", aliases: ["тульчин", "тульчина"] },
  nemyriv: { name: "Nemyriv", nameUk: "Немирів", lat: 48.978, lon: 28.843, oblast: "Vinnytsia", aliases: ["немирів", "немирова", "немиров"] },
  bershad: { name: "Bershad", nameUk: "Бершадь", lat: 48.372, lon: 29.532, oblast: "Vinnytsia", aliases: ["бершадь"] },
  chechelnyk: { name: "Chechelnyk", nameUk: "Чечельник", lat: 48.215, lon: 29.354, oblast: "Vinnytsia", aliases: ["чечельник", "чечельника"] },
  tyshkivka: { name: "Tyshkivka", nameUk: "Тишківка", lat: 48.494, lon: 30.929, oblast: "Kirovohrad", aliases: ["тишківка", "тишківки", "тишківку"] },
  popilnia: { name: "Popilnia", nameUk: "Попільня", lat: 49.946, lon: 29.457, oblast: "Zhytomyr", aliases: ["попільня", "попільню"] },
  andrushivka: { name: "Andrushivka", nameUk: "Андрушівка", lat: 50.028, lon: 29.023, oblast: "Zhytomyr", aliases: ["андрушівка", "андрушівку"] },
  chudniv: { name: "Chudniv", nameUk: "Чуднів", lat: 50.052, lon: 28.097, oblast: "Zhytomyr", aliases: ["чуднів", "чуднова", "чуднов"] },
  kostopil: { name: "Kostopil", nameUk: "Костопіль", lat: 50.884, lon: 26.447, oblast: "Rivne", aliases: ["костопіль", "костополь"] },
  zdolbuniv: { name: "Zdolbuniv", nameUk: "Здолбунів", lat: 50.511, lon: 26.259, oblast: "Rivne", aliases: ["здолбунів", "здолбунов"] },
  ostroh: { name: "Ostroh", nameUk: "Острог", lat: 50.329, lon: 26.514, oblast: "Rivne", aliases: ["острог", "острога"] },
  novovolynsk: { name: "Novovolynsk", nameUk: "Нововолинськ", lat: 50.727, lon: 24.165, oblast: "Volyn", aliases: ["нововолинськ", "нововолынск"] },
  kamin_kashyrskyi: { name: "Kamin-Kashyrskyi", nameUk: "Камінь-Каширський", lat: 51.621, lon: 24.961, oblast: "Volyn", aliases: ["камінь-каширський"] },
  kamianets_podilskyi: { name: "Kamianets-Podilskyi", nameUk: "Кам'янець-Подільський", lat: 48.683, lon: 26.583, oblast: "Khmelnytskyi", aliases: ["кам'янець-подільський", "каменец-подольский"] },
  polonne: { name: "Polonne", nameUk: "Полонне", lat: 50.123, lon: 27.510, oblast: "Khmelnytskyi", aliases: ["полонне", "полонного"] },
  iziaslav: { name: "Iziaslav", nameUk: "Ізяслав", lat: 50.119, lon: 26.821, oblast: "Khmelnytskyi", aliases: ["ізяслав", "изяслав"] },
  krasyliv: { name: "Krasyliv", nameUk: "Красилів", lat: 49.651, lon: 26.974, oblast: "Khmelnytskyi", aliases: ["красилів", "красилов"] },
  volochysk: { name: "Volochysk", nameUk: "Волочиськ", lat: 49.535, lon: 26.200, oblast: "Khmelnytskyi", aliases: ["волочиськ", "волочиск"] },
  stryi: { name: "Stryi", nameUk: "Стрий", lat: 49.262, lon: 23.850, oblast: "Lviv", aliases: ["стрий", "стрия", "стрый"] },
  drohobych: { name: "Drohobych", nameUk: "Дрогобич", lat: 49.354, lon: 23.505, oblast: "Lviv", aliases: ["дрогобич", "дрогобича", "дрогобыч"] },
  sheptytskyi: { name: "Sheptytskyi", nameUk: "Шептицький", lat: 50.386, lon: 24.229, oblast: "Lviv", aliases: ["шептицький", "червоноград"] },
  sambir: { name: "Sambir", nameUk: "Самбір", lat: 49.518, lon: 23.203, oblast: "Lviv", aliases: ["самбір", "самбора", "самбор"] },
  brody: { name: "Brody", nameUk: "Броди", lat: 50.087, lon: 25.147, oblast: "Lviv", aliases: ["броди", "броды"] },
  yavoriv: { name: "Yavoriv", nameUk: "Яворів", lat: 49.947, lon: 23.393, oblast: "Lviv", aliases: ["яворів", "яворова", "яворов"] },
  kalush: { name: "Kalush", nameUk: "Калуш", lat: 49.026, lon: 24.365, oblast: "Ivano-Frankivsk", aliases: ["калуш", "калуша"] },
  kolomyia: { name: "Kolomyia", nameUk: "Коломия", lat: 48.531, lon: 25.040, oblast: "Ivano-Frankivsk", aliases: ["коломия", "коломию", "коломыя"] },
  burshtyn: { name: "Burshtyn", nameUk: "Бурштин", lat: 49.261, lon: 24.630, oblast: "Ivano-Frankivsk", aliases: ["бурштин", "бурштинська тес", "бурштын"] },
  chortkiv: { name: "Chortkiv", nameUk: "Чортків", lat: 49.017, lon: 25.798, oblast: "Ternopil", aliases: ["чортків", "чорткова", "чортков"] },
  kremenets: { name: "Kremenets", nameUk: "Кременець", lat: 50.108, lon: 25.727, oblast: "Ternopil", aliases: ["кременець", "кременец"] },
  mukachevo: { name: "Mukachevo", nameUk: "Мукачево", lat: 48.441, lon: 22.718, oblast: "Zakarpattia", aliases: ["мукачево", "мукачеве"] },
  khust: { name: "Khust", nameUk: "Хуст", lat: 48.181, lon: 23.298, oblast: "Zakarpattia", aliases: ["хуст", "хуста"] },
  beryslav: { name: "Beryslav", nameUk: "Берислав", lat: 46.842, lon: 33.428, oblast: "Kherson", isFrontline: true, aliases: ["берислав", "берислава"] },
  chornobaivka: { name: "Chornobaivka", nameUk: "Чорнобаївка", lat: 46.701, lon: 32.553, oblast: "Kherson", isFrontline: true, aliases: ["чорнобаївка", "чорнобаївку", "чернобаевка"] },
  antonivka: { name: "Antonivka", nameUk: "Антонівка", lat: 46.678, lon: 32.736, oblast: "Kherson", isFrontline: true, aliases: ["антонівка", "антонівку", "антоновка"] },
  bilozerka: { name: "Bilozerka", nameUk: "Білозерка", lat: 46.625, lon: 32.442, oblast: "Kherson", isFrontline: true, aliases: ["білозерка", "білозерку", "белозерка"] },
  kushuhum: { name: "Kushuhum", nameUk: "Кушугум", lat: 47.710, lon: 35.217, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["кушугум", "кушугума"] },
  malokaterynivka: { name: "Malokaterynivka", nameUk: "Малокатеринівка", lat: 47.656, lon: 35.259, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["малокатеринівка", "малокатеринівку"] },
  balabyne: { name: "Balabyne", nameUk: "Балабине", lat: 47.743, lon: 35.221, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["балабине", "балабино"] },
  enerhodar: { name: "Enerhodar", nameUk: "Енергодар", lat: 47.499, lon: 34.656, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["енергодар", "энергодар"] },
  tokmak: { name: "Tokmak", nameUk: "Токмак", lat: 47.252, lon: 35.706, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["токмак", "токмака"] },
  zhovti_vody: { name: "Zhovti Vody", nameUk: "Жовті Води", lat: 48.348, lon: 33.503, oblast: "Dnipropetrovsk", aliases: ["жовті води", "жовтих вод", "желтые воды"] },
  ternivka: { name: "Ternivka", nameUk: "Тернівка", lat: 48.524, lon: 36.077, oblast: "Dnipropetrovsk", aliases: ["тернівка", "тернівку", "терновка"] },
  shakhtarske: { name: "Shakhtarske", nameUk: "Шахтарське", lat: 48.346, lon: 36.402, oblast: "Dnipropetrovsk", aliases: ["шахтарське", "першотравенськ"] },
  solone: { name: "Solone", nameUk: "Солоне", lat: 48.206, lon: 34.872, oblast: "Dnipropetrovsk", aliases: ["солоне", "солоного"] },
  pokrov_dp: { name: "Pokrov", nameUk: "Покров", lat: 47.653, lon: 34.084, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["покров", "покрова"] },
  tsarychanka: { name: "Tsarychanka", nameUk: "Царичанка", lat: 48.938, lon: 34.481, oblast: "Dnipropetrovsk", aliases: ["царичанка", "царичанку"] },
  novoukrainka: { name: "Novoukrainka", nameUk: "Новоукраїнка", lat: 48.316, lon: 31.527, oblast: "Kirovohrad", aliases: ["новоукраїнка", "новоукраїнку", "новоукраинка"] },
  bobrynets: { name: "Bobrynets", nameUk: "Бобринець", lat: 48.058, lon: 32.159, oblast: "Kirovohrad", aliases: ["бобринець", "бобринця", "бобринец"] },
  pomichna: { name: "Pomichna", nameUk: "Помічна", lat: 48.243, lon: 31.406, oblast: "Kirovohrad", aliases: ["помічна", "помічну"] },
  myrnohrad: { name: "Myrnohrad", nameUk: "Мирноград", lat: 48.291, lon: 37.268, oblast: "Donetsk", isFrontline: true, aliases: ["мирноград", "мирнограда"] },
  selydove: { name: "Selydove", nameUk: "Селидове", lat: 48.150, lon: 37.304, oblast: "Donetsk", isFrontline: true, aliases: ["селидове", "селидово"] },
  kurakhove: { name: "Kurakhove", nameUk: "Курахове", lat: 47.985, lon: 37.291, oblast: "Donetsk", isFrontline: true, aliases: ["курахове", "курахово"] },
  chasiv_yar: { name: "Chasiv Yar", nameUk: "Часів Яр", lat: 48.591, lon: 37.835, oblast: "Donetsk", isFrontline: true, aliases: ["часів яр", "часов яр"] },
  toretsk: { name: "Toretsk", nameUk: "Торецьк", lat: 48.397, lon: 37.854, oblast: "Donetsk", isFrontline: true, aliases: ["торецьк", "торецк"] },
  sviatohirsk: { name: "Sviatohirsk", nameUk: "Святогірськ", lat: 49.041, lon: 37.567, oblast: "Donetsk", isFrontline: true, aliases: ["святогірськ", "святогорск"] },
  siversk: { name: "Siversk", nameUk: "Сіверськ", lat: 48.868, lon: 38.106, oblast: "Donetsk", isFrontline: true, aliases: ["сіверськ", "северск"] },
  berestyn: { name: "Berestyn", nameUk: "Берестин", lat: 49.372, lon: 35.457, oblast: "Kharkiv", aliases: ["берестин", "красноград"] },
  zlatopil: { name: "Zlatopil", nameUk: "Златопіль", lat: 49.387, lon: 36.214, oblast: "Kharkiv", aliases: ["златопіль", "первомайський"] },
  zmiiv: { name: "Zmiiv", nameUk: "Зміїв", lat: 49.687, lon: 36.357, oblast: "Kharkiv", isFrontline: true, aliases: ["зміїв", "змієва", "змиев"] },
  merefa: { name: "Merefa", nameUk: "Мерефа", lat: 49.814, lon: 36.062, oblast: "Kharkiv", isFrontline: true, aliases: ["мерефа", "мерефу"] },
  pisochyn: { name: "Pisochyn", nameUk: "Пісочин", lat: 49.955, lon: 36.110, oblast: "Kharkiv", isFrontline: true, aliases: ["пісочин", "песочин"] },
  valky: { name: "Valky", nameUk: "Валки", lat: 49.839, lon: 35.622, oblast: "Kharkiv", aliases: ["валки", "валок"] },
  kozacha_lopan: { name: "Kozacha Lopan", nameUk: "Козача Лопань", lat: 50.335, lon: 36.170, oblast: "Kharkiv", isFrontline: true, aliases: ["козача лопань", "казачья лопань"] },
  lyptsi: { name: "Lyptsi", nameUk: "Липці", lat: 50.207, lon: 36.425, oblast: "Kharkiv", isFrontline: true, aliases: ["липці", "липцы"] },
  staryi_saltiv: { name: "Staryi Saltiv", nameUk: "Старий Салтів", lat: 50.077, lon: 36.794, oblast: "Kharkiv", isFrontline: true, aliases: ["старий салтів", "старый салтов"] },
  pechenihy: { name: "Pechenihy", nameUk: "Печеніги", lat: 49.874, lon: 36.939, oblast: "Kharkiv", isFrontline: true, aliases: ["печеніги", "печенеги"] },
  velykyi_burluk: { name: "Velykyi Burluk", nameUk: "Великий Бурлук", lat: 50.068, lon: 37.392, oblast: "Kharkiv", isFrontline: true, aliases: ["великий бурлук", "великого бурлука"] },
  nova_vodolaha: { name: "Nova Vodolaha", nameUk: "Нова Водолага", lat: 49.721, lon: 35.875, oblast: "Kharkiv", aliases: ["нова водолага", "нову водолагу", "новая водолага"] },

  // Air-corridor settlements reported by alerts.in.ua/llm §4 THREAT ACTIVITY (exact real coordinates, no oblast-capital fallback)
  chabany: { name: "Chabany", nameUk: "Чабани", lat: 50.340, lon: 30.422, oblast: "Kyiv", aliases: ["чабани", "чабанів"] },
  feodosiivska: { name: "Feodosiivska", nameUk: "Ходосівка", lat: 50.281, lon: 30.525, oblast: "Kyiv", aliases: ["феодосіївська", "ходосівка", "ходосівку", "лісники"] },
  mala_divytsia: { name: "Mala Divytsia", nameUk: "Мала Дівиця", lat: 50.707, lon: 32.164, oblast: "Chernihiv", aliases: ["мала дівиця", "малу дівицю"] },
  raukhivka: { name: "Raukhivka", nameUk: "Раухівка", lat: 47.168, lon: 30.822, oblast: "Odesa", aliases: ["раухівка", "раухівку"] },
  skorokhodove: { name: "Skorokhodove", nameUk: "Скороходове", lat: 49.682, lon: 35.111, oblast: "Poltava", aliases: ["скороходове", "скороходового"] },
  dobroslav: { name: "Dobroslav", nameUk: "Доброслав", lat: 46.819, lon: 30.945, oblast: "Odesa", aliases: ["доброслав", "доброслава"] },
  opishnia: { name: "Opishnia", nameUk: "Опішня", lat: 50.057, lon: 34.614, oblast: "Poltava", aliases: ["опішня", "опішню", "опішні"] },
  zavodske: { name: "Zavodske", nameUk: "Заводське", lat: 50.402, lon: 33.375, oblast: "Poltava", aliases: ["заводське", "заводського"] },
  kamianka: { name: "Kamianka", nameUk: "Кам'янка", lat: 49.031, lon: 32.099, oblast: "Cherkasy", aliases: ["кам'янка", "кам'янку", "камянка"] },
  vilshana: { name: "Vilshana", nameUk: "Вільшана", lat: 49.210, lon: 31.217, oblast: "Cherkasy", aliases: ["вільшана", "вільшану"] },
  buialyk: { name: "Buialyk", nameUk: "Буялик", lat: 46.974, lon: 30.651, oblast: "Odesa", aliases: ["буялик", "буялика"] },
  drabiv: { name: "Drabiv", nameUk: "Драбів", lat: 49.960, lon: 32.148, oblast: "Cherkasy", aliases: ["драбів", "драбова"] },
  novoorzhytske: { name: "Novoorzhytske", nameUk: "Новооржицьке", lat: 49.985, lon: 32.728, oblast: "Poltava", aliases: ["новооржицьке", "новооржицького"] },
  velyka_bahachka: { name: "Velyka Bahachka", nameUk: "Велика Багачка", lat: 49.786, lon: 33.723, oblast: "Poltava", aliases: ["велика багачка", "велику багачку"] },
  bilyky: { name: "Bilyky", nameUk: "Білики", lat: 49.254, lon: 34.274, oblast: "Poltava", aliases: ["білики", "біликів"] },
  slobozhanske: { name: "Slobozhanske", nameUk: "Слобожанське", lat: 49.591, lon: 36.529, oblast: "Kharkiv", aliases: ["слобожанське", "комсомольське"] },
  kutsurub: { name: "Kutsurub", nameUk: "Куцуруб", lat: 46.657, lon: 31.946, oblast: "Mykolaiv", aliases: ["куцуруб", "куцуруба"] },
  velyka_dymerka: { name: "Velyka Dymerka", nameUk: "Велика Димерка", lat: 50.593, lon: 30.907, oblast: "Kyiv", aliases: ["велика димерка", "велику димерку"] },
  baturyn: { name: "Baturyn", nameUk: "Батурин", lat: 51.341, lon: 32.877, oblast: "Chernihiv", aliases: ["батурин", "батурина"] },
  varva: { name: "Varva", nameUk: "Варва", lat: 50.495, lon: 32.721, oblast: "Chernihiv", aliases: ["варва", "варву"] },
  kulykivka: { name: "Kulykivka", nameUk: "Куликівка", lat: 51.374, lon: 31.644, oblast: "Chernihiv", aliases: ["куликівка", "куликівку"] },
  sribne: { name: "Sribne", nameUk: "Срібне", lat: 50.664, lon: 32.919, oblast: "Chernihiv", aliases: ["срібне", "срібного"] },
  talalaivka: { name: "Talalaivka", nameUk: "Талалаївка", lat: 50.833, lon: 33.140, oblast: "Chernihiv", aliases: ["талалаївка", "талалаївку"] },
  nedryhailiv: { name: "Nedryhailiv", nameUk: "Недригайлів", lat: 50.835, lon: 33.880, oblast: "Sumy", aliases: ["недригайлів", "недригайлова"] },
  lypova_dolyna: { name: "Lypova Dolyna", nameUk: "Липова Долина", lat: 50.563, lon: 33.794, oblast: "Sumy", aliases: ["липова долина", "липову долину"] },
  buryn: { name: "Buryn", nameUk: "Буринь", lat: 51.196, lon: 33.829, oblast: "Sumy", aliases: ["буринь", "бурині"] },
  putyvl: { name: "Putyvl", nameUk: "Путивль", lat: 51.336, lon: 33.868, oblast: "Sumy", isFrontline: true, aliases: ["путивль", "путивля"] },
  seredyna_buda: { name: "Seredyna-Buda", nameUk: "Середина-Буда", lat: 52.186, lon: 34.036, oblast: "Sumy", isFrontline: true, aliases: ["середина-буда", "середину-буду"] },
  znob_novhorodske: { name: "Znob-Novhorodske", nameUk: "Зноб-Новгородське", lat: 52.266, lon: 33.597, oblast: "Sumy", isFrontline: true, aliases: ["зноб-новгородське"] },
  voronizh: { name: "Voronizh", nameUk: "Вороніж", lat: 51.768, lon: 33.468, oblast: "Sumy", aliases: ["вороніж"] },
  kotelva: { name: "Kotelva", nameUk: "Котельва", lat: 50.068, lon: 34.760, oblast: "Poltava", aliases: ["котельва", "котельву"] },
  chutove: { name: "Chutove", nameUk: "Чутове", lat: 49.721, lon: 35.166, oblast: "Poltava", aliases: ["чутове", "чутового"] },
  novi_sanzhary: { name: "Novi Sanzhary", nameUk: "Нові Санжари", lat: 49.335, lon: 34.316, oblast: "Poltava", aliases: ["нові санжари", "нових санжар"] },
  dykanka: { name: "Dykanka", nameUk: "Диканька", lat: 49.824, lon: 34.531, oblast: "Poltava", aliases: ["диканька", "диканьку"] },
  mashivka: { name: "Mashivka", nameUk: "Машівка", lat: 49.442, lon: 34.871, oblast: "Poltava", aliases: ["машівка", "машівку"] },
  orzhytsia: { name: "Orzhytsia", nameUk: "Оржиця", lat: 49.788, lon: 32.703, oblast: "Poltava", aliases: ["оржиця", "оржицю"] },
  shyshaky: { name: "Shyshaky", nameUk: "Шишаки", lat: 49.878, lon: 34.011, oblast: "Poltava", aliases: ["шишаки", "шишаків"] },
  chornukhy: { name: "Chornukhy", nameUk: "Чорнухи", lat: 50.273, lon: 32.942, oblast: "Poltava", aliases: ["чорнухи"] },
  chornobai: { name: "Chornobai", nameUk: "Чорнобай", lat: 49.669, lon: 32.327, oblast: "Cherkasy", aliases: ["чорнобай", "чорнобая"] },
  horodyshche: { name: "Horodyshche", nameUk: "Городище", lat: 49.288, lon: 31.448, oblast: "Cherkasy", aliases: ["городище", "городища"] },
  lysianka: { name: "Lysianka", nameUk: "Лисянка", lat: 49.254, lon: 30.825, oblast: "Cherkasy", aliases: ["лисянка", "лисянку"] },
  mankivka: { name: "Mankivka", nameUk: "Маньківка", lat: 48.963, lon: 30.341, oblast: "Cherkasy", aliases: ["маньківка", "маньківку"] },
  khrystynivka: { name: "Khrystynivka", nameUk: "Христинівка", lat: 48.817, lon: 29.973, oblast: "Cherkasy", aliases: ["христинівка", "христинівку"] },
  monastyryshche: { name: "Monastyryshche", nameUk: "Монастирище", lat: 48.992, lon: 29.805, oblast: "Cherkasy", aliases: ["монастирище"] },
  katerynopil: { name: "Katerynopil", nameUk: "Катеринопіль", lat: 48.955, lon: 31.132, oblast: "Cherkasy", aliases: ["катеринопіль"] },
  vorzel: { name: "Vorzel", nameUk: "Ворзель", lat: 50.548, lon: 30.145, oblast: "Kyiv", aliases: ["ворзель"] },
  kotsiubynske: { name: "Kotsiubynske", nameUk: "Коцюбинське", lat: 50.489, lon: 30.334, oblast: "Kyiv", aliases: ["коцюбинське"] },
  baryshivka: { name: "Baryshivka", nameUk: "Баришівка", lat: 50.354, lon: 31.318, oblast: "Kyiv", aliases: ["баришівка", "баришівку"] },
  berezan: { name: "Berezan", nameUk: "Березань", lat: 50.308, lon: 31.474, oblast: "Kyiv", aliases: ["березань"] },
  zhurivka: { name: "Zghurivka", nameUk: "Згурівка", lat: 50.491, lon: 31.777, oblast: "Kyiv", aliases: ["згурівка", "згурівку"] },
  rokytne: { name: "Rokytne", nameUk: "Рокитне", lat: 49.687, lon: 30.474, oblast: "Kyiv", aliases: ["рокитне", "рокитного"] },
  tarashcha: { name: "Tarashcha", nameUk: "Тараща", lat: 49.561, lon: 30.501, oblast: "Kyiv", aliases: ["тараща", "таращу"] },
  stavyshche: { name: "Stavyshche", nameUk: "Ставище", lat: 49.389, lon: 30.193, oblast: "Kyiv", aliases: ["ставище", "ставища"] },
  tetiiv: { name: "Tetiiv", nameUk: "Тетіїв", lat: 49.371, lon: 29.682, oblast: "Kyiv", aliases: ["тетіїв", "тетієва"] },
  volodarka: { name: "Volodarka", nameUk: "Володарка", lat: 49.524, lon: 29.914, oblast: "Kyiv", aliases: ["володарка", "володарку"] },
  uzyn: { name: "Uzyn", nameUk: "Узин", lat: 49.826, lon: 30.415, oblast: "Kyiv", aliases: ["узин", "узина"] },
  rzhyshchiv: { name: "Rzhyshchiv", nameUk: "Ржищів", lat: 49.967, lon: 31.045, oblast: "Kyiv", aliases: ["ржищів", "ржищева"] },
  kozyn: { name: "Kozyn", nameUk: "Козин", lat: 50.218, lon: 30.659, oblast: "Kyiv", aliases: ["козин", "козина"] },
  hlevakha: { name: "Hlevakha", nameUk: "Глеваха", lat: 50.268, lon: 30.318, oblast: "Kyiv", aliases: ["глеваха", "глеваху"] },
  novovorontsovka: { name: "Novovorontsovka", nameUk: "Нововоронцовка", lat: 47.498, lon: 33.917, oblast: "Kherson", isFrontline: true, aliases: ["нововоронцовка", "нововоронцовку"] },
  esman: { name: "Esman", nameUk: "Есмань", lat: 51.771, lon: 34.067, oblast: "Sumy", isFrontline: true, aliases: ["есмань", "есмані"] },
  chaplyne: { name: "Chaplyne", nameUk: "Чаплине", lat: 48.128, lon: 36.236, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["чаплине", "чаплиного"] },
  dubovyky: { name: "Dubovyky", nameUk: "Дубовики", lat: 48.209, lon: 36.185, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["дубовики", "дубовиківська"] },
  narodychi: { name: "Narodychi", nameUk: "Народичі", lat: 51.203, lon: 29.082, oblast: "Zhytomyr", aliases: ["народичі", "народичів"] },
  parafiivka: { name: "Parafiivka", nameUk: "Парафіївка", lat: 50.875, lon: 32.641, oblast: "Chernihiv", aliases: ["парафіївка", "парафіївку"] },
  ichnia: { name: "Ichnia", nameUk: "Ічня", lat: 50.863, lon: 32.394, oblast: "Chernihiv", aliases: ["ічня", "ічню", "ічні"] },
  korop: { name: "Korop", nameUk: "Короп", lat: 51.566, lon: 32.956, oblast: "Chernihiv", aliases: ["короп", "коропа"] },
  komyshnia: { name: "Komyshnia", nameUk: "Комишня", lat: 50.184, lon: 33.686, oblast: "Poltava", aliases: ["комишня", "комишню"] },
  petrivka_romenska: { name: "Petrivka-Romenska", nameUk: "Петрівка-Роменська", lat: 50.370, lon: 33.751, oblast: "Poltava", aliases: ["петрівка-роменська", "петрівку-роменську"] },
  stepne_zp: { name: "Stepne", nameUk: "Степне", lat: 47.795, lon: 35.308, oblast: "Zaporizhzhia", isFrontline: true, aliases: ["степне", "степненська"] },
  novooleksandrivka_dp: { name: "Novooleksandrivka", nameUk: "Новоолександрівка", lat: 48.348, lon: 34.996, oblast: "Dnipropetrovsk", aliases: ["новоолександрівка", "новоолександрівку"] },
  vynohradar: { name: "Vynohradar", nameUk: "Виноградар (Київ)", lat: 50.509, lon: 30.422, oblast: "Kyiv", aliases: ["виноградар", "виноградаря"] },
  pochaina: { name: "Pochaina", nameUk: "Почайна (Київ)", lat: 50.487, lon: 30.498, oblast: "Kyiv", aliases: ["почайна", "почайну", "петрівка"] },
  podil: { name: "Podil", nameUk: "Поділ (Київ)", lat: 50.468, lon: 30.516, oblast: "Kyiv", aliases: ["поділ", "подолу", "подолі"] },
  darnytskyi_bridge: { name: "Darnytskyi Bridge", nameUk: "Дарницький міст (Київ)", lat: 50.416, lon: 30.586, oblast: "Kyiv", aliases: ["дарницький міст", "дарницького мосту"] },
  darnytsia: { name: "Darnytsia", nameUk: "Дарниця (Київ)", lat: 50.455, lon: 30.635, oblast: "Kyiv", aliases: ["дарниця", "дарницю", "дарниці"] },
  pozniaky: { name: "Pozniaky", nameUk: "Позняки (Київ)", lat: 50.398, lon: 30.633, oblast: "Kyiv", aliases: ["позняки", "позняків"] },
  osokorky: { name: "Osokorky", nameUk: "Осокорки (Київ)", lat: 50.392, lon: 30.614, oblast: "Kyiv", aliases: ["осокорки", "осокорків"] },
  teremky: { name: "Teremky", nameUk: "Теремки (Київ)", lat: 50.369, lon: 30.456, oblast: "Kyiv", aliases: ["теремки", "теремків"] },
  sviatoshyn: { name: "Sviatoshyn", nameUk: "Святошин (Київ)", lat: 50.458, lon: 30.367, oblast: "Kyiv", aliases: ["святошин", "святошино"] },
  borshchahivka: { name: "Borshchahivka", nameUk: "Борщагівка (Київ)", lat: 50.426, lon: 30.379, oblast: "Kyiv", aliases: ["борщагівка", "борщагівку"] },
  zhuliany: { name: "Zhuliany", nameUk: "Жуляни (Київ)", lat: 50.402, lon: 30.449, oblast: "Kyiv", aliases: ["жуляни", "жулян"] },
  lukianivka: { name: "Lukianivka", nameUk: "Лук'янівка (Київ)", lat: 50.463, lon: 30.482, oblast: "Kyiv", aliases: ["лук'янівка", "лук'янівку"] },
  pechersk: { name: "Pechersk", nameUk: "Печерськ (Київ)", lat: 50.427, lon: 30.543, oblast: "Kyiv", aliases: ["печерськ", "печерська"] },
  vita_lytovska: { name: "Vita-Lytovska", nameUk: "Віта-Литовська", lat: 50.319, lon: 30.548, oblast: "Kyiv", aliases: ["віта-литовська", "віту-литовську", "чапаєвка"] },
  olyshivka: { name: "Olyshivka", nameUk: "Олишівка", lat: 51.224, lon: 31.328, oblast: "Chernihiv", aliases: ["олишівка", "олишівку"] },
  ripky: { name: "Ripky", nameUk: "Ріпки", lat: 51.800, lon: 31.085, oblast: "Chernihiv", aliases: ["ріпки", "ріпок"] },
  sosnytsia: { name: "Sosnytsia", nameUk: "Сосниця", lat: 51.526, lon: 32.500, oblast: "Chernihiv", aliases: ["сосниця", "сосницю"] },
  vysokopillia: { name: "Vysokopillia", nameUk: "Високопілля", lat: 47.492, lon: 33.310, oblast: "Kherson", aliases: ["високопілля", "високопільська"] },
  arkhanhelske: { name: "Arkhanhelske", nameUk: "Архангельське", lat: 47.430, lon: 33.407, oblast: "Kherson", aliases: ["архангельське", "архангельського"] },
  velyka_oleksandrivka: { name: "Velyka Oleksandrivka", nameUk: "Велика Олександрівка", lat: 47.319, lon: 33.303, oblast: "Kherson", aliases: ["велика олександрівка", "велику олександрівку"] },
  karnaukhivka: { name: "Karnaukhivka", nameUk: "Карнаухівка", lat: 48.471, lon: 34.728, oblast: "Dnipropetrovsk", aliases: ["карнаухівка", "карнаухівку"] },
  trostianets_vn: { name: "Trostianets (Vinnytsia)", nameUk: "Тростянець (Вінниччина)", lat: 48.513, lon: 29.228, oblast: "Vinnytsia", aliases: ["тростянець вінницької", "тростянецька громада"] },
  ananiv: { name: "Ananiv", nameUk: "Ананьїв", lat: 47.721, lon: 29.961, oblast: "Odesa", aliases: ["ананьїв", "ананьєва"] },
  teplodar: { name: "Teplodar", nameUk: "Теплодар", lat: 46.504, lon: 30.325, oblast: "Odesa", aliases: ["теплодар", "теплодара"] },
  kryve_ozero: { name: "Kryve Ozero", nameUk: "Криве Озеро", lat: 47.949, lon: 30.335, oblast: "Mykolaiv", aliases: ["криве озеро", "кривого озера"] },
  vradiivka: { name: "Vradiivka", nameUk: "Врадіївка", lat: 47.861, lon: 30.592, oblast: "Mykolaiv", aliases: ["врадіївка", "врадіївку", "врадіївки"] },
  arbuzynka: { name: "Arbuzynka", nameUk: "Арбузинка", lat: 47.907, lon: 31.314, oblast: "Mykolaiv", aliases: ["арбузинка", "арбузинку"] },
  bratske: { name: "Bratske", nameUk: "Братське", lat: 47.865, lon: 31.573, oblast: "Mykolaiv", aliases: ["братське", "братського"] },
  blahovishchenske: { name: "Blahovishchenske", nameUk: "Благовіщенське", lat: 48.329, lon: 30.232, oblast: "Kirovohrad", aliases: ["благовіщенське", "благовіщенського"] },
  holovanivsk: { name: "Holovanivsk", nameUk: "Голованівськ", lat: 48.384, lon: 30.448, oblast: "Kirovohrad", aliases: ["голованівськ", "голованівська"] },
  vilshanka: { name: "Vilshanka", nameUk: "Вільшанка", lat: 48.288, lon: 30.869, oblast: "Kirovohrad", aliases: ["вільшанка", "вільшанку"] },
  dobrovelychkivka: { name: "Dobrovelychkivka", nameUk: "Добровеличківка", lat: 48.382, lon: 31.182, oblast: "Kirovohrad", aliases: ["добровеличківка", "добровеличківку"] },
  novoarkhanhelsk: { name: "Novoarkhanhelsk", nameUk: "Новоархангельськ", lat: 48.666, lon: 30.819, oblast: "Kirovohrad", aliases: ["новоархангельськ", "новоархангельська"] },
  mala_vyska: { name: "Mala Vyska", nameUk: "Мала Виска", lat: 48.643, lon: 31.637, oblast: "Kirovohrad", aliases: ["мала виска", "малу виску"] },
  novomyrhorod: { name: "Novomyrhorod", nameUk: "Новомиргород", lat: 48.789, lon: 31.650, oblast: "Kirovohrad", aliases: ["новомиргород", "новомиргорода"] },
  petrove: { name: "Petrove", nameUk: "Петрове", lat: 48.326, lon: 33.257, oblast: "Kirovohrad", aliases: ["петрове", "петрового"] },
  savran: { name: "Savran", nameUk: "Саврань", lat: 48.134, lon: 30.084, oblast: "Odesa", aliases: ["саврань", "саврані"] },
  liubashivka: { name: "Liubashivka", nameUk: "Любашівка", lat: 47.838, lon: 30.260, oblast: "Odesa", aliases: ["любашівка", "любашівку"] },
  kodyma: { name: "Kodyma", nameUk: "Кодима", lat: 48.096, lon: 29.124, oblast: "Odesa", aliases: ["кодима", "кодиму"] },
  pishchanka: { name: "Pishchanka", nameUk: "Піщанка", lat: 48.206, lon: 28.890, oblast: "Vinnytsia", aliases: ["піщанка", "піщанку"] },
  kryzhopil: { name: "Kryzhopil", nameUk: "Крижопіль", lat: 48.384, lon: 28.867, oblast: "Vinnytsia", aliases: ["крижопіль", "крижополя"] },
  pokrovske_dp: { name: "Pokrovske (Dnipropetrovsk)", nameUk: "Покровське (Дніпроп.)", lat: 47.983, lon: 36.235, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["маломихайлівська", "маломихайлівка"] },
  shyriaieve: { name: "Shyriaieve", nameUk: "Ширяєве", lat: 47.386, lon: 30.189, oblast: "Odesa", aliases: ["ширяєве", "ширяєвого", "ширяєво"] },
  pobuzke: { name: "Pobuzke", nameUk: "Побузьке", lat: 48.166, lon: 30.594, oblast: "Kirovohrad", aliases: ["побузьке", "побузького"] },
  sedniv: { name: "Sedniv", nameUk: "Седнів", lat: 51.644, lon: 31.563, oblast: "Chernihiv", aliases: ["седнів", "седнева"] },
  okny: { name: "Okny", nameUk: "Окни", lat: 47.541, lon: 29.464, oblast: "Odesa", aliases: ["окни", "окон"] },
  velykomykhailivka: { name: "Velykomykhailivka", nameUk: "Великомихайлівка", lat: 47.078, lon: 29.851, oblast: "Odesa", aliases: ["великомихайлівка", "великомихайлівку"] },
  tarutyne: { name: "Tarutyne", nameUk: "Тарутине", lat: 46.191, lon: 29.146, oblast: "Odesa", aliases: ["тарутине", "бессарабське"] },
  sarata: { name: "Sarata", nameUk: "Сарата", lat: 46.020, lon: 29.665, oblast: "Odesa", aliases: ["сарата", "сарату"] },
  kompaniivka: { name: "Kompaniivka", nameUk: "Компаніївка", lat: 48.252, lon: 32.203, oblast: "Kirovohrad", aliases: ["компаніївка", "компаніївку"] },
  onufriivka: { name: "Onufriivka", nameUk: "Онуфріївка", lat: 48.902, lon: 33.444, oblast: "Kirovohrad", aliases: ["онуфріївка", "онуфріївку"] },
  tomakivka: { name: "Tomakivka", nameUk: "Томаківка", lat: 47.817, lon: 34.746, oblast: "Dnipropetrovsk", aliases: ["томаківка", "томаківку"] },
  krynychky: { name: "Krynychky", nameUk: "Кринички", lat: 48.374, lon: 34.462, oblast: "Dnipropetrovsk", aliases: ["кринички", "криничок"] },
  verkhnodniprovsk: { name: "Verkhnodniprovsk", nameUk: "Верхньодніпровськ", lat: 48.647, lon: 34.337, oblast: "Dnipropetrovsk", aliases: ["верхньодніпровськ", "верхньодніпровська"] },
  petrykivka: { name: "Petrykivka", nameUk: "Петриківка", lat: 48.729, lon: 34.629, oblast: "Dnipropetrovsk", aliases: ["петриківка", "петриківку"] },
  petropavlivka_dp: { name: "Petropavlivka", nameUk: "Петропавлівка", lat: 48.455, lon: 36.437, oblast: "Dnipropetrovsk", isFrontline: true, aliases: ["петропавлівка", "петропавлівку"] },
  bereznehuvate: { name: "Bereznehuvate", nameUk: "Березнегувате", lat: 47.310, lon: 32.851, oblast: "Mykolaiv", aliases: ["березнегувате", "березнегуватого"] },
  kehychivka: { name: "Kehychivka", nameUk: "Кегичівка", lat: 49.285, lon: 35.758, oblast: "Kharkiv", aliases: ["кегичівка", "кегичівку"] },
  sakhnovshchyna: { name: "Sakhnovshchyna", nameUk: "Сахновщина", lat: 49.146, lon: 35.875, oblast: "Kharkiv", aliases: ["сахновщина", "сахновщину"] },
  kolomak: { name: "Kolomak", nameUk: "Коломак", lat: 49.840, lon: 35.311, oblast: "Kharkiv", aliases: ["коломак", "коломака"] },
  krasnokutsk: { name: "Krasnokutsk", nameUk: "Краснокутськ", lat: 50.056, lon: 35.154, oblast: "Kharkiv", aliases: ["краснокутськ", "краснокутська"] },
  blyzniuky: { name: "Blyzniuky", nameUk: "Близнюки", lat: 48.856, lon: 36.556, oblast: "Kharkiv", aliases: ["близнюки", "близнюків"] },
  dvorichna: { name: "Dvorichna", nameUk: "Дворічна", lat: 49.849, lon: 37.669, oblast: "Kharkiv", isFrontline: true, aliases: ["дворічна", "дворічну"] },
  nosivka: { name: "Nosivka", nameUk: "Носівка", lat: 50.931, lon: 31.584, oblast: "Chernihiv", aliases: ["носівка", "носівку"] },
  hradyzk: { name: "Hradyzk", nameUk: "Градизьк", lat: 49.233, lon: 33.133, oblast: "Poltava", aliases: ["градизьк", "градизька"] },
  korsun_shevchenkivskyi: { name: "Korsun-Shevchenkivskyi", nameUk: "Корсунь-Шевченківський", lat: 49.420, lon: 31.262, oblast: "Cherkasy", aliases: ["корсунь-шевченківський", "корсунь"] },
  sharhorod: { name: "Sharhorod", nameUk: "Шаргород", lat: 48.751, lon: 28.081, oblast: "Vinnytsia", aliases: ["шаргород", "шаргорода"] },
  lityn: { name: "Lityn", nameUk: "Літин", lat: 49.327, lon: 28.082, oblast: "Vinnytsia", aliases: ["літин", "літина"] },
  illintsi: { name: "Illintsi", nameUk: "Іллінці", lat: 49.105, lon: 29.208, oblast: "Vinnytsia", aliases: ["іллінці", "іллінців"] },
  pohrebyshche: { name: "Pohrebyshche", nameUk: "Погребище", lat: 49.488, lon: 29.272, oblast: "Vinnytsia", aliases: ["погребище", "погребища"] },
  yampil_vn: { name: "Yampil", nameUk: "Ямпіль", lat: 48.245, lon: 28.282, oblast: "Vinnytsia", aliases: ["ямпіль", "ямполя"] },
  tomashpil: { name: "Tomashpil", nameUk: "Томашпіль", lat: 48.545, lon: 28.515, oblast: "Vinnytsia", aliases: ["томашпіль", "томашполя"] },
  murovani_kurylivtsi: { name: "Murovani Kurylivtsi", nameUk: "Муровані Курилівці", lat: 48.724, lon: 27.515, oblast: "Vinnytsia", aliases: ["муровані курилівці", "мурованих курилівців"] },
  buky: { name: "Buky", nameUk: "Буки", lat: 49.092, lon: 30.405, oblast: "Cherkasy", aliases: ["буки", "буків"] },

  // Polissia, Volyn, Zhytomyr, Cherkasy, Vinnytsia & Bukovyna air-corridor settlements (OSM / GeoNames verified)
  slovechne: { name: "Slovechne", nameUk: "Словечне", lat: 51.3779, lon: 28.3582, oblast: "Zhytomyr", aliases: ["словечне", "словечного", "словечному", "словечанськ"] },
  tsvitkove: { name: "Tsvitkove", nameUk: "Цвіткове", lat: 49.1549, lon: 31.5319, oblast: "Cherkasy", aliases: ["цвіткове", "цвіткового", "цвітковому", "цветково"] },
  dubrovytsia: { name: "Dubrovytsia", nameUk: "Дубровиця", lat: 51.5708, lon: 26.5637, oblast: "Rivne", aliases: ["дубровиця", "дубровицю", "дубровиці"] },
  zarichne: { name: "Zarichne", nameUk: "Зарічне", lat: 51.8139, lon: 26.1308, oblast: "Rivne", aliases: ["зарічне", "зарічного", "зарічному"] },
  volodymyrets: { name: "Volodymyrets", nameUk: "Володимирець", lat: 51.4191, lon: 26.1435, oblast: "Rivne", aliases: ["володимирець", "володимирця"] },
  rafalivka: { name: "Rafalivka", nameUk: "Рафалівка", lat: 51.3118, lon: 25.9932, oblast: "Rivne", aliases: ["рафалівка", "рафалівку", "рафалівці"] },
  klesiv: { name: "Klesiv", nameUk: "Клесів", lat: 51.3146, lon: 26.8949, oblast: "Rivne", aliases: ["клесів", "клесова"] },
  manevychi: { name: "Manevychi", nameUk: "Маневичі", lat: 51.2938, lon: 25.5306, oblast: "Volyn", aliases: ["маневичі", "маневичів", "маневичах"] },
  liubeshiv: { name: "Liubeshiv", nameUk: "Любешів", lat: 51.7631, lon: 25.4992, oblast: "Volyn", aliases: ["любешів", "любешова"] },
  ratne: { name: "Ratne", nameUk: "Ратне", lat: 51.6692, lon: 24.5264, oblast: "Volyn", aliases: ["ратне", "ратного", "ратному"] },
  shatsk: { name: "Shatsk", nameUk: "Шацьк", lat: 51.4993, lon: 23.9359, oblast: "Volyn", aliases: ["шацьк", "шацька"] },
  liuboml: { name: "Liuboml", nameUk: "Любомль", lat: 51.2254, lon: 24.0323, oblast: "Volyn", aliases: ["любомль", "любомля"] },
  poliske: { name: "Poliske", nameUk: "Поліське", lat: 51.2405, lon: 29.3890, oblast: "Kyiv", aliases: ["поліське", "поліського"] },
  luhyny: { name: "Luhyny", nameUk: "Лугини", lat: 51.0790, lon: 28.3988, oblast: "Zhytomyr", aliases: ["лугини", "лугин"] },
  yemilchyne: { name: "Yemilchyne", nameUk: "Ємільчине", lat: 50.8719, lon: 27.8020, oblast: "Zhytomyr", aliases: ["ємільчине", "ємільчиного"] },
  khoroshiv: { name: "Khoroshiv", nameUk: "Хорошів", lat: 50.5948, lon: 28.4449, oblast: "Zhytomyr", aliases: ["хорошів", "хорошева"] },
  pulyny: { name: "Pulyny", nameUk: "Пулини", lat: 50.4661, lon: 28.2608, oblast: "Zhytomyr", aliases: ["пулини", "пулин"] },
  cherniakhiv: { name: "Cherniakhiv", nameUk: "Черняхів", lat: 50.4541, lon: 28.6672, oblast: "Zhytomyr", aliases: ["черняхів", "черняхова"] },
  romaniv: { name: "Romaniv", nameUk: "Романів", lat: 50.1473, lon: 27.9314, oblast: "Zhytomyr", aliases: ["романів", "романова"] },
  liubar: { name: "Liubar", nameUk: "Любар", lat: 49.9232, lon: 27.7511, oblast: "Zhytomyr", aliases: ["любар", "любара"] },
  ruzhyn: { name: "Ruzhyn", nameUk: "Ружин", lat: 49.7218, lon: 29.2187, oblast: "Zhytomyr", aliases: ["ружин", "ружина"] },
  baranivka: { name: "Baranivka", nameUk: "Баранівка", lat: 50.2969, lon: 27.6622, oblast: "Zhytomyr", aliases: ["баранівка", "баранівку", "баранівці"] },
  bahacheve: { name: "Bahacheve", nameUk: "Багачеве", lat: 49.0119, lon: 31.0714, oblast: "Cherkasy", aliases: ["багачеве", "багачевого", "ватутіне", "ватутіного"] },
  khotyn: { name: "Khotyn", nameUk: "Хотин", lat: 48.5055, lon: 26.4898, oblast: "Chernivtsi", aliases: ["хотин", "хотина"] },
  sokyriany: { name: "Sokyriany", nameUk: "Сокиряни", lat: 48.4491, lon: 27.4114, oblast: "Chernivtsi", aliases: ["сокиряни", "сокирян"] },
  kelmentsi: { name: "Kelmentsi", nameUk: "Кельменці", lat: 48.4664, lon: 26.8328, oblast: "Chernivtsi", aliases: ["кельменці", "кельменців"] },
  novodnistrovsk: { name: "Novodnistrovsk", nameUk: "Новодністровськ", lat: 48.5832, lon: 27.4366, oblast: "Chernivtsi", aliases: ["новодністровськ", "новодністровська"] },
  novoselytsia: { name: "Novoselytsia", nameUk: "Новоселиця", lat: 48.2181, lon: 26.2677, oblast: "Chernivtsi", aliases: ["новоселиця", "новоселицю", "новоселиці"] },
  storozhynets: { name: "Storozhynets", nameUk: "Сторожинець", lat: 48.1594, lon: 25.7214, oblast: "Chernivtsi", aliases: ["сторожинець", "сторожинця"] },
  kitsman: { name: "Kitsman", nameUk: "Кіцмань", lat: 48.4387, lon: 25.7611, oblast: "Chernivtsi", aliases: ["кіцмань", "кіцманя"] },
  zastavna: { name: "Zastavna", nameUk: "Заставна", lat: 48.5214, lon: 25.8426, oblast: "Chernivtsi", aliases: ["заставна", "заставну", "заставній"] },
  vyzhnytsia: { name: "Vyzhnytsia", nameUk: "Вижниця", lat: 48.2448, lon: 25.1811, oblast: "Chernivtsi", aliases: ["вижниця", "вижницю", "вижниці"] },
  putyla: { name: "Putyla", nameUk: "Путила", lat: 47.9934, lon: 25.0876, oblast: "Chernivtsi", aliases: ["путила", "путилу", "путилі"] },
  hlyboka: { name: "Hlyboka", nameUk: "Глибока", lat: 48.0876, lon: 25.9284, oblast: "Chernivtsi", aliases: ["глибока", "глибоку", "глибокій"] },
  hnivan: { name: "Hnivan", nameUk: "Гнівань", lat: 49.0939, lon: 28.3378, oblast: "Vinnytsia", aliases: ["гнівань", "гнівані"] },
  tyvriv: { name: "Tyvriv", nameUk: "Тиврів", lat: 49.0121, lon: 28.5004, oblast: "Vinnytsia", aliases: ["тиврів", "тиврова"] },

  // Operational region centroids (matched only when no specific city/town fits)
  kyivshchyna: { name: "Kyiv Region", nameUk: "Київщина", lat: 50.45, lon: 30.52, oblast: "Kyiv", isRegion: true, aliases: ["київщина", "київщини", "київщину", "київщині", "київська область", "киевская область"] },
  zhytomyrshchyna: { name: "Zhytomyr Region", nameUk: "Житомирщина", lat: 50.50, lon: 28.60, oblast: "Zhytomyr", isRegion: true, aliases: ["житомирщина", "житомирщини", "житомирщину", "житомирщині", "житомирська область"] },
  chernihivshchyna: { name: "Chernihiv Region", nameUk: "Чернігівщина", lat: 51.50, lon: 31.80, oblast: "Chernihiv", isRegion: true, aliases: ["чернігівщина", "чернігівщини", "чернігівщину", "чернігівщині", "чернігівська область"] },
  sumshchyna: { name: "Sumy Region", nameUk: "Сумщина", lat: 50.90, lon: 34.50, oblast: "Sumy", isRegion: true, isFrontline: true, aliases: ["сумщина", "сумщини", "сумщину", "сумщині", "сумська область"] },
  poltavshchyna: { name: "Poltava Region", nameUk: "Полтавщина", lat: 49.60, lon: 34.00, oblast: "Poltava", isRegion: true, aliases: ["полтавщина", "полтавщини", "полтавщину", "полтавщині", "полтавська область"] },
  cherkashchyna: { name: "Cherkasy Region", nameUk: "Черкащина", lat: 49.40, lon: 31.50, oblast: "Cherkasy", isRegion: true, aliases: ["черкащина", "черкащини", "черкащину", "черкащині", "черкашині", "черкашини", "черкашину", "черкаська область"] },
  rivnenshchyna: { name: "Rivne Region", nameUk: "Рівненщина", lat: 50.80, lon: 26.50, oblast: "Rivne", isRegion: true, aliases: ["рівненщина", "рівненщини", "рівненщину", "рівненщині", "рівненська область"] },
  volyn_reg: { name: "Volyn Region", nameUk: "Волинь", lat: 51.00, lon: 25.00, oblast: "Volyn", isRegion: true, aliases: ["волинь", "волині", "волинська область"] },
  khmelnychchyna: { name: "Khmelnytskyi Region", nameUk: "Хмельниччина", lat: 49.50, lon: 27.00, oblast: "Khmelnytskyi", isRegion: true, aliases: ["хмельниччина", "хмельниччини", "хмельниччину", "хмельниччині", "хмельницька область"] },
  vinnychchyna: { name: "Vinnytsia Region", nameUk: "Вінниччина", lat: 49.10, lon: 28.50, oblast: "Vinnytsia", isRegion: true, aliases: ["вінниччина", "вінниччини", "вінниччину", "вінниччині", "вінницька область"] },
  dnipropetrovshchyna: { name: "Dnipro Region", nameUk: "Дніпропетровщина", lat: 48.50, lon: 35.00, oblast: "Dnipropetrovsk", isRegion: true, aliases: ["дніпропетровщина", "дніпропетровщини", "дніпропетровщину", "дніпропетровщині", "дніпропетровська область"] },
  kharkivshchyna: { name: "Kharkiv Region", nameUk: "Харківщина", lat: 49.80, lon: 36.50, oblast: "Kharkiv", isRegion: true, isFrontline: true, aliases: ["харківщина", "харківщини", "харківщину", "харківщині", "харківська область", "харьковская область"] },
  odeshchyna: { name: "Odesa Region", nameUk: "Одещина", lat: 46.80, lon: 30.30, oblast: "Odesa", isRegion: true, aliases: ["одещина", "одещини", "одещину", "одещині", "одеська область"] },
  mykolaivshchyna: { name: "Mykolaiv Region", nameUk: "Миколаївщина", lat: 47.20, lon: 32.00, oblast: "Mykolaiv", isRegion: true, aliases: ["миколаївщина", "миколаївщини", "миколаївщину", "миколаївщині", "миколаївська область"] },
  kirovohradshchyna: { name: "Kirovohrad Region", nameUk: "Кіровоградщина", lat: 48.50, lon: 32.00, oblast: "Kirovohrad", isRegion: true, aliases: ["кіровоградщина", "кіровоградщини", "кіровоградщину", "кіровоградщині", "кіровоградська область"] },
  zaporizhzhia_reg: { name: "Zaporizhzhia Region", nameUk: "Запорізька область", lat: 47.70, lon: 35.40, oblast: "Zaporizhzhia", isRegion: true, isFrontline: true, aliases: ["запорізька область", "запоріжчини", "запоріжчині", "запорожская область"] },
  donetsk_reg: { name: "Donetsk Region", nameUk: "Донеччина", lat: 48.40, lon: 37.30, oblast: "Donetsk", isRegion: true, isFrontline: true, aliases: ["донеччина", "донеччини", "донеччині", "донецька область", "донецкая область"] },
  lvivshchyna: { name: "Lviv Region", nameUk: "Львівщина", lat: 49.84, lon: 24.03, oblast: "Lviv", isRegion: true, aliases: ["львівщина", "львівщини", "львівщину", "львівщині", "львівська область"] },
  ternopilshchyna: { name: "Ternopil Region", nameUk: "Тернопільщина", lat: 49.55, lon: 25.59, oblast: "Ternopil", isRegion: true, aliases: ["тернопільщина", "тернопільщини", "тернопільщину", "тернопільщині", "тернопільська область"] },
  bukovyna: { name: "Chernivtsi Region", nameUk: "Буковина", lat: 48.29, lon: 25.94, oblast: "Chernivtsi", isRegion: true, aliases: ["буковина", "буковини", "буковині", "буковину", "чернівецька область"] },
  prykarpattia: { name: "Ivano-Frankivsk Region", nameUk: "Прикарпаття", lat: 48.92, lon: 24.71, oblast: "Ivano-Frankivsk", isRegion: true, aliases: ["прикарпаття", "прикарпатті", "прикарпаттю", "івано-франківська область"] },
  khersonshchyna: { name: "Kherson Region", nameUk: "Херсонщина", lat: 46.75, lon: 32.80, oblast: "Kherson", isRegion: true, isFrontline: true, aliases: ["херсонщина", "херсонщини", "херсонщину", "херсонщині", "херсонська область"] }
};

export const isInsideUkraineGeo = (lat: number, lon: number): boolean => {
  if (lat < 44.3 || lat > 52.45 || lon < 22.1 || lon > 40.3) {
    return false;
  }
  return isPointInPolygon(lat, lon, UKRAINE_BORDER_POLYGON);
};

// Compass directions in Ukrainian / Russian / English
export const COMPASS_DIRECTIONS: Record<string, number> = {
  "північ": 0,
  "север": 0,
  "north": 0,
  "північний схід": 45,
  "північно-східний": 45,
  "северо-восток": 45,
  "northeast": 45,
  "схід": 90,
  "восток": 90,
  "east": 90,
  "південний схід": 135,
  "південно-східний": 135,
  "юго-восток": 135,
  "southeast": 135,
  "південь": 180,
  "юг": 180,
  "south": 180,
  "південний захід": 225,
  "південно-західний": 225,
  "юго-запад": 225,
  "southwest": 225,
  "захід": 270,
  "запад": 270,
  "west": 270,
  "північний захід": 315,
  "північно-західний": 315,
  "северо-запад": 315,
  "northwest": 315
};

// "FROM <direction>" -> vector heads in opposite compass direction!
const FROM_DIRECTION_PHRASES: Array<{ phrase: string; heading: number }> = [
  { phrase: "з північного сходу", heading: 225 },
  { phrase: "із північного сходу", heading: 225 },
  { phrase: "с северо востока", heading: 225 },
  { phrase: "з північного заходу", heading: 135 },
  { phrase: "із північного заходу", heading: 135 },
  { phrase: "с северо запада", heading: 135 },
  { phrase: "з південного сходу", heading: 315 },
  { phrase: "із південного сходу", heading: 315 },
  { phrase: "с юго востока", heading: 315 },
  { phrase: "з південного заходу", heading: 45 },
  { phrase: "із південного заходу", heading: 45 },
  { phrase: "с юго запада", heading: 45 },
  { phrase: "з півночі", heading: 180 },
  { phrase: "із півночі", heading: 180 },
  { phrase: "с севера", heading: 180 },
  { phrase: "з півдня", heading: 0 },
  { phrase: "із півдня", heading: 0 },
  { phrase: "с юга", heading: 0 },
  { phrase: "зі сходу", heading: 270 },
  { phrase: "з сходу", heading: 270 },
  { phrase: "с востока", heading: 270 },
  { phrase: "із заходу", heading: 90 },
  { phrase: "з заходу", heading: 90 },
  { phrase: "с запада", heading: 90 }
];

const LATIN_TO_CYRILLIC_HOMOGLYPHS: Record<string, string> = {
  a: "а",
  c: "с",
  e: "е",
  i: "і",
  k: "к",
  m: "м",
  o: "о",
  p: "р",
  t: "т",
  x: "х",
  y: "у",
  A: "А",
  B: "В",
  C: "С",
  E: "Е",
  H: "Н",
  I: "І",
  K: "К",
  M: "М",
  O: "О",
  P: "Р",
  T: "Т",
  X: "Х",
  Y: "У"
};

/**
 * Replaces Latin lookalike homoglyphs inside words containing Cyrillic letters
 * (common in Telegram monitoring channels to evade anti-spam filters, e.g. "Пуcки KAБів").
 * Pure Latin tokens (FPV, UAV, Shahed) are left intact.
 */
export const deobfuscateCyrillic = (text: string): string =>
  text.replace(/[\p{L}\p{N}'’ʼ]+/gu, (token) => {
    if (!/[\u0400-\u04FF]/.test(token)) return token;
    return token.replace(/[aceikmoptxyABCEHIKMOPTXY]/g, (ch) => LATIN_TO_CYRILLIC_HOMOGLYPHS[ch] ?? ch);
  });

const DISTRICT_STEM_MAP: Record<string, string> = {
  "територіальна": "",
  "селищна": "",
  "міська": "",
  "громада": "",
  "район": "",
  "золотоніський": "золотоноша",
  "подільський": "подільськ",
  "лубенський": "лубни",
  "прилуцький": "прилуки",
  "бучанський": "буча",
  "вишгородський": "вишгород",
  "коростенський": "коростень",
  "звягельський": "звягель",
  "роменський": "ромни",
  "конотопський": "конотоп",
  "криворізький": "кривий ріг",
  "лозівський": "лозова",
  "чугуївський": "чугуїв",
  "павлоградський": "павлоград",
  "дніпровський": "дніпро",
  "нікопольський": "нікополь",
  "куп'янський": "куп'янськ",
  "ізюмський": "ізюм",
  "ніжинський": "ніжин",
  "охтирський": "охтирка",
  "корюківський": "корюківка",
  "синельниківський": "синельникове",
  "березівський": "березівка",
  "василівський": "василівка",
  "пологівський": "пологи",
  "волноваський": "волноваха",
  "краматорський": "краматорськ",
  "покровський": "покровськ",
  "бахмутський": "бахмут",
  "маріупольський": "маріуполь",
  "мелітопольський": "мелітополь",
  "бердянський": "бердянськ",
  "чернігівський": "чернігів",
  "сумський": "суми",
  "харківський": "харків",
  "запорізький": "запоріжжя",
  "черкаський": "черкаси",
  "новгород-сіверський": "новгород-сіверський",
  "кальміуський": "донецьк",
  "горлівський": "горлівка",
  "донецький": "донецьк",
  "красноградський": "берестин",
  "берестинський": "берестин",
  "богодухівський": "богодухів",
  "шосткинський": "шостка",
  "білоцерківський": "біла церква",
  "бориспільський": "бориспіль",
  "броварський": "бровари",
  "обухівський": "обухів",
  "фастівський": "фастів",
  "житомирський": "житомир",
  "бердичівський": "бердичів",
  "вінницький": "вінниця",
  "жмеринський": "жмеринка",
  "гайсинський": "гайсин",
  "тульчинський": "тульчин",
  "хмільницький": "хмільник",
  "полтавський": "полтава",
  "кременчуцький": "кременчук",
  "миргородський": "миргород",
  "уманський": "умань",
  "звенигородський": "звенигородка",
  "кропивницький": "кропивницький",
  "олександрійський": "олександрія",
  "новоукраїнський": "новоукраїнка",
  "херсонський": "херсон",
  "бериславський": "берислав",
  "миколаївський": "миколаїв",
  "баштанський": "баштанка",
  "первомайський": "первомайськ",
  "вознесенський": "вознесенськ",
  "одеський": "одеса",
  "ізмаїльський": "ізмаїл",
  "болградський": "болград",
  "роздільнянський": "роздільна",
  "кам'янський": "кам'янське",
  "самарівський": "самар",
  "новомосковський": "самар",
  "хмельницький": "хмельницький",
  "шепетівський": "шепетівка",
  "рівненський": "рівне",
  "дубенський": "дубно",
  "сарненський": "сарни",
  "вараський": "вараш",
  "луцький": "луцьк",
  "ковельський": "ковель",
  "володимирський": "володимир",
  "тернопільський": "тернопіль",
  "чортківський": "чортків",
  "кременецький": "кременець",
  "львівський": "львів",
  "дрогобицький": "дрогобич",
  "стрийський": "стрий",
  "самбірський": "самбір",
  "яворівський": "яворів",
  "золочівський": "золочів",
  "червоноградський": "шептицький",
  "івано-франківський": "івано-франківськ",
  "калуський": "калуш",
  "коломийський": "коломия",
  "чернівецький": "чернівці",
  "ужгородський": "ужгород",
  "мукачівський": "мукачево",
  "хустський": "хуст",
  "липецька": "липці",
  "вовчанська": "вовчанськ",
  "марганецька": "марганець",
  "покровська": "покров",
  "червоногригорівська": "червоногригорівка",
  "малинській": "малин",
  "малинська": "малин"
};

export const normalizeUkText = (text: string): string => {
  const cleaned = deobfuscateCyrillic(text)
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((tok) => (Object.hasOwn(DISTRICT_STEM_MAP, tok) ? DISTRICT_STEM_MAP[tok] : tok))
    .filter(Boolean)
    .join(" ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
};

export const calculateBearing = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(deltaLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);
  const theta = Math.atan2(y, x);
  return Math.round(((theta * 180) / Math.PI + 360) % 360);
};

interface MatchedMention {
  key: string;
  point: GeoPoint;
  pos: number;
  termLen: number;
}

interface PrecomputedCityEntry {
  key: string;
  point: GeoPoint;
  terms: Array<{ len: number; needle: string }>;
  enRegex?: RegExp;
}

// Common Ukrainian/Russian nouns, adjectives, and foreign city stems that naive vowel stripping
// or consonant alternation would otherwise falsely map onto small Ukrainian settlements.
const AMBIGUOUS_CITY_TERM_STOPLIST = new Set([
  "південн",
  "південне",
  "українці",
  "окон",
  "сарат",
  "архангельськ",
  "глибок",
  "широк",
  "солон",
  "срібн",
  "братськ",
  "поділ",
  "мен",
  "полог",
  "заток"
]);

function buildNormalizedCityTerms(point: GeoPoint): Array<{ len: number; needle: string }> {
  const termSet = new Set<string>();
  const nameLower = normalizeUkText(point.nameUk);
  if (nameLower) {
    termSet.add(nameLower);
    if (nameLower.length > 4 && /[аяеоиуію]$/.test(nameLower)) {
      const stem = nameLower.slice(0, -1);
      if (!AMBIGUOUS_CITY_TERM_STOPLIST.has(stem)) {
        termSet.add(stem);
      }
    }
    // Ukrainian locative/dative consonant alternation: -ка -> -ці, -га -> -зі, -ха -> -сі
    if (nameLower.length > 4 && nameLower.endsWith("ка")) {
      const alt = `${nameLower.slice(0, -2)}ці`;
      if (!AMBIGUOUS_CITY_TERM_STOPLIST.has(alt)) termSet.add(alt);
    } else if (nameLower.length > 4 && nameLower.endsWith("га")) {
      const alt = `${nameLower.slice(0, -2)}зі`;
      if (!AMBIGUOUS_CITY_TERM_STOPLIST.has(alt)) termSet.add(alt);
    } else if (nameLower.length > 4 && nameLower.endsWith("ха")) {
      const alt = `${nameLower.slice(0, -2)}сі`;
      if (!AMBIGUOUS_CITY_TERM_STOPLIST.has(alt)) termSet.add(alt);
    }
  }
  for (const a of point.aliases ?? []) {
    const normA = normalizeUkText(a);
    if (normA && !AMBIGUOUS_CITY_TERM_STOPLIST.has(normA)) termSet.add(normA);
  }
  const compiled: Array<{ len: number; needle: string }> = [];
  for (const term of termSet) {
    if (term.length >= 3 && !AMBIGUOUS_CITY_TERM_STOPLIST.has(term)) {
      compiled.push({ len: term.length, needle: ` ${term}` });
    }
  }
  return compiled;
}

const PRECOMPUTED_CITY_ENTRIES: PrecomputedCityEntry[] = Object.entries(UKRAINE_CITIES).map(([key, point]) => ({
  key,
  point,
  terms: buildNormalizedCityTerms(point)
}));
const MAX_DYNAMIC_CITIES = 400;
const DYNAMIC_CITY_ENTRIES = new Map<string, PrecomputedCityEntry>();

/**
 * Registers a dynamically resolved Ukrainian settlement into the in-memory gazetteer
 * after verifying it lies strictly inside Ukrainian-controlled territory.
 */
export function registerDynamicCity(key: string, point: GeoPoint): boolean {
  if (!key || !point?.name || !point?.nameUk) return false;
  if (!isControlledUkraineLocation(point.lat, point.lon)) return false;
  const normKey = key.toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
  if (!DYNAMIC_CITY_ENTRIES.has(normKey) && DYNAMIC_CITY_ENTRIES.size >= MAX_DYNAMIC_CITIES) {
    const oldestKey = DYNAMIC_CITY_ENTRIES.keys().next().value;
    if (oldestKey) DYNAMIC_CITY_ENTRIES.delete(oldestKey);
  }
  const esc = point.name.length >= 3 ? point.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
  DYNAMIC_CITY_ENTRIES.set(normKey, {
    key: normKey,
    point,
    terms: buildNormalizedCityTerms(point),
    enRegex: esc && !point.isRegion ? new RegExp(`\\b${esc}\\b`, "i") : undefined
  });
  return true;
}

/**
 * Searches dynamically registered settlements by exact English word boundary.
 */
export function findDynamicEnglishPlace(text: string): GeoPoint | null {
  if (DYNAMIC_CITY_ENTRIES.size === 0 || !text) return null;
  let best: { point: GeoPoint; idx: number; len: number } | null = null;
  for (const entry of DYNAMIC_CITY_ENTRIES.values()) {
    if (!entry.enRegex) continue;
    const m = entry.enRegex.exec(text);
    if (m && (!best || m.index < best.idx || (m.index === best.idx && entry.point.name.length > best.len))) {
      best = { point: entry.point, idx: m.index, len: entry.point.name.length };
    }
  }
  return best ? best.point : null;
}

function findAllMentionsInNormalized(normalized: string): MatchedMention[] {
  const padded = ` ${normalized} `;
  const found: MatchedMention[] = [];

  const combinedEntries =
    DYNAMIC_CITY_ENTRIES.size > 0
      ? [...PRECOMPUTED_CITY_ENTRIES, ...Array.from(DYNAMIC_CITY_ENTRIES.values())]
      : PRECOMPUTED_CITY_ENTRIES;

  for (const { key, point, terms } of combinedEntries) {
    let bestPos = Infinity;
    let bestTermLen = 0;
    for (const { len, needle } of terms) {
      // Match whole-token prefix (space before term) so substrings inside unrelated words don't trigger
      const idx = padded.indexOf(needle);
      if (idx !== -1) {
        const afterChar = padded[idx + 1 + len];
        // Ensure full word match or Cyrillic inflection (<= 3 extra letters for noun case endings)
        const nextSpace = padded.indexOf(" ", idx + 1);
        const wordLen = nextSpace === -1 ? len : nextSpace - (idx + 1);
        if (wordLen <= len + 3 || afterChar === " ") {
          if (idx < bestPos || (idx === bestPos && len > bestTermLen)) {
            bestPos = idx;
            bestTermLen = len;
          }
        }
      }
    }

    if (bestPos < Infinity) {
      found.push({ key, point, pos: bestPos, termLen: bestTermLen });
    }
  }

  // Deduplicate matches at the exact same token position by keeping the longest matching settlement name
  // (e.g. "на Васильківку" matches "васильківка" [len 11] and must not also match "васильків" [len 9])
  const byPos = new Map<number, { key: string; point: GeoPoint; pos: number; termLen: number }>();
  for (const item of found) {
    const prev = byPos.get(item.pos);
    if (
      !prev ||
      item.termLen > prev.termLen ||
      (item.termLen === prev.termLen && !item.point.isRegion && prev.point.isRegion)
    ) {
      byPos.set(item.pos, item);
    }
  }

  const deduped = Array.from(byPos.values());
  deduped.sort((a, b) => a.pos - b.pos || (a.point.isRegion ? 1 : 0) - (b.point.isRegion ? 1 : 0));
  return deduped;
}

export const findCityInText = (text: string): GeoPoint | null => {
  const normalized = normalizeUkText(text);
  const mentions = findAllMentionsInNormalized(normalized);
  if (mentions.length === 0) return null;
  // Prefer specific town/city over generic region centroid if any town exists
  const specific = mentions.find((m) => !m.point.isRegion);
  return specific ? specific.point : mentions[0].point;
};

export interface GeoContextResult {
  origin?: { key: string; point: GeoPoint };
  destination?: { key: string; point: GeoPoint };
  primary?: { key: string; point: GeoPoint };
  approachHeading?: number;
  isApproachingDestination?: boolean;
}

/**
 * Extracts structured route semantics from natural-language tactical alerts:
 * - "на Миколаїв із заходу" -> destination: Миколаїв, approachHeading: 90, isApproachingDestination: true
 * - "з Київщини на Житомирщину, курсом на Овруч" -> origin: Київщина, destination: Овруч
 * - "у напрямку м. Запоріжжя з півдня" -> destination: Запоріжжя, approachHeading: 0, isApproachingDestination: true
 */
export const findGeoContextInText = (text: string, regionHint?: string): GeoContextResult => {
  const normalized = normalizeUkText(text);
  const mentions = findAllMentionsInNormalized(normalized);

  let approachHeading: number | undefined;
  let isFromDirection = false;
  for (const item of FROM_DIRECTION_PHRASES) {
    if (normalized.includes(item.phrase)) {
      approachHeading = item.heading;
      isFromDirection = true;
      break;
    }
  }

  const specificMentions = mentions.filter((m) => !m.point.isRegion);
  const regionMentions = mentions.filter((m) => m.point.isRegion);

  // Use regionHint if only generic mentions or to resolve region
  if (specificMentions.length >= 2) {
    const first = specificMentions[0];
    const last = specificMentions[specificMentions.length - 1];
    const heading = approachHeading ?? calculateBearing(first.point.lat, first.point.lon, last.point.lat, last.point.lon);
    return {
      origin: { key: first.key, point: first.point },
      destination: { key: last.key, point: last.point },
      primary: { key: first.key, point: first.point },
      approachHeading: heading,
      isApproachingDestination: true
    };
  }

  if (specificMentions.length === 1) {
    const city = specificMentions[0];
    // Check if there is an explicit "на/в бік/у напрямку <city>" pattern -> city is DESTINATION
    const cityAliases = [normalizeUkText(city.point.nameUk), ...(city.point.aliases ?? []).map(normalizeUkText)];
    const isDestPhrase = cityAliases.some(
      (a) =>
        normalized.includes(`на ${a.slice(0, Math.max(4, a.length - 1))}`) ||
        normalized.includes(`у напрямку`) ||
        normalized.includes(`в бік`) ||
        normalized.includes(`в сторону`) ||
        normalized.includes(`напрямок`) ||
        normalized.includes(`курсом на`)
    );

    // If there is a separate origin oblast distinct from destination city's oblast (e.g. "з Київщини на Овруч")
    const originRegion = regionMentions.find(
      (r) =>
        r.pos < city.pos &&
        r.point.oblast !== city.point.oblast
    );

    if (originRegion) {
      const heading = approachHeading ?? calculateBearing(originRegion.point.lat, originRegion.point.lon, city.point.lat, city.point.lon);
      return {
        origin: { key: originRegion.key, point: originRegion.point },
        destination: { key: city.key, point: city.point },
        primary: { key: city.key, point: city.point },
        approachHeading: heading,
        isApproachingDestination: true
      };
    }

    return {
      destination: isDestPhrase || isFromDirection ? { key: city.key, point: city.point } : undefined,
      primary: { key: city.key, point: city.point },
      approachHeading: approachHeading ?? findDirectionInText(text, city.point) ?? undefined,
      isApproachingDestination: Boolean((isDestPhrase && isFromDirection) || isFromDirection)
    };
  }

  if (regionMentions.length >= 2) {
    const first = regionMentions[0];
    const last = regionMentions[regionMentions.length - 1];
    return {
      origin: { key: first.key, point: first.point },
      destination: { key: last.key, point: last.point },
      primary: { key: first.key, point: first.point },
      approachHeading: approachHeading ?? calculateBearing(first.point.lat, first.point.lon, last.point.lat, last.point.lon),
      isApproachingDestination: true
    };
  }

  if (regionMentions.length === 1) {
    const reg = regionMentions[0];
    return {
      primary: { key: reg.key, point: reg.point },
      approachHeading: approachHeading ?? findDirectionInText(text, reg.point) ?? undefined,
      isApproachingDestination: false
    };
  }

  if (regionHint) {
    const hintMentions = findAllMentionsInNormalized(normalizeUkText(regionHint));
    if (hintMentions.length > 0) {
      return {
        primary: { key: hintMentions[0].key, point: hintMentions[0].point },
        approachHeading: approachHeading ?? findDirectionInText(text, hintMentions[0].point) ?? undefined
      };
    }
  }

  return {};
};

export const findDirectionInText = (text: string, originCity?: GeoPoint | null): number | null => {
  const normalized = normalizeUkText(text);

  // 1. Explicit "FROM <direction>" means target moves in the OPPOSITE compass direction
  for (const item of FROM_DIRECTION_PHRASES) {
    if (normalized.includes(item.phrase)) {
      return item.heading;
    }
  }

  // 2. If text targets another city: e.g. "курсом на Овруч" or "на Полтаву"
  if (originCity) {
    const mentions = findAllMentionsInNormalized(normalized);
    for (const m of mentions) {
      if (m.point.nameUk.toLowerCase() === originCity.nameUk.toLowerCase()) continue;
      if (m.point.isRegion && mentions.some((x) => !x.point.isRegion && x !== m)) continue;
      return calculateBearing(originCity.lat, originCity.lon, m.point.lat, m.point.lon);
    }
  }

  // 3. Multi-word compass directions first (longest phrase wins before single-word "північ"/"захід")
  const sortedCompass = Object.entries(COMPASS_DIRECTIONS).sort((a, b) => b[0].length - a[0].length);
  for (const [phrase, deg] of sortedCompass) {
    if (normalized.includes(phrase)) {
      return deg;
    }
  }

  // 4. Adjectival forms ("курс західний", "на захід")
  if (normalized.includes("північно західн") || normalized.includes("северо западн")) return 315;
  if (normalized.includes("північно східн") || normalized.includes("северо восточн")) return 45;
  if (normalized.includes("південно західн") || normalized.includes("юго западн")) return 225;
  if (normalized.includes("південно східн") || normalized.includes("юго восточн")) return 135;
  if (normalized.includes("західн") || normalized.includes("западн") || normalized.includes("на захід")) return 270;
  if (normalized.includes("східн") || normalized.includes("восточн") || normalized.includes("на схід")) return 90;
  if (normalized.includes("північн") || normalized.includes("северн") || normalized.includes("на північ")) return 0;
  if (normalized.includes("південн") || normalized.includes("южн") || normalized.includes("на південь")) return 180;

  return null;
};

// Active Line of Contact (Лінія бойового зіткнення / ЛБЗ) from North-East Kharkiv to Kinburn Spit ([lon, lat])
export const FRONTLINE_POLYLINE: Array<[number, number]> = [
  [37.750, 50.000],
  [37.742, 49.880],
  [37.721, 49.720],
  [37.820, 49.620],
  [37.940, 49.560],
  [37.962, 49.490],
  [37.985, 49.380],
  [38.005, 49.230],
  [38.021, 49.120],
  [38.030, 49.030],
  [38.140, 48.970],
  [38.240, 48.920],
  [38.252, 48.860],
  [38.180, 48.810],
  [38.080, 48.750],
  [37.970, 48.710],
  [37.860, 48.600],
  [37.842, 48.580],
  [37.940, 48.530],
  [37.972, 48.470],
  [37.960, 48.430],
  [37.900, 48.400],
  [37.860, 48.380],
  [37.840, 48.330],
  [37.580, 48.300],
  [37.470, 48.280],
  [37.380, 48.260],
  [37.340, 48.280],
  [37.330, 48.210],
  [37.320, 48.160],
  [37.300, 48.140],
  [37.320, 48.090],
  [37.370, 48.040],
  [37.300, 47.990],
  [37.240, 47.950],
  [37.190, 47.860],
  [37.250, 47.780],
  [37.080, 47.790],
  [36.980, 47.810],
  [36.830, 47.840],
  [36.810, 47.760],
  [36.630, 47.740],
  [36.460, 47.690],
  [36.260, 47.650],
  [36.000, 47.530],
  [35.880, 47.510],
  [35.840, 47.440],
  [35.820, 47.420],
  [35.610, 47.510],
  [35.370, 47.540],
  [35.280, 47.430],
  [35.000, 47.380],
  [34.650, 47.500],
  [34.000, 47.200],
  [33.370, 46.840],
  [33.080, 46.730],
  [32.720, 46.640],
  [32.480, 46.540],
  [31.850, 46.510]
];

interface BoundingPolygon {
  ring: Array<[number, number]>;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

let dynamicOccupiedPolygons: BoundingPolygon[] = [];

/**
 * Updates cached live DeepStateMap occupied/contested polygons for fast point-in-polygon gating.
 */
export function setDynamicOccupiedPolygons(rings: Array<Array<[number, number]>>): void {
  const next: BoundingPolygon[] = [];
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4) continue;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    const latLonRing: Array<[number, number]> = [];
    for (const pt of ring) {
      const lon = pt[0];
      const lat = pt[1];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      latLonRing.push([lat, lon]);
    }
    if (latLonRing.length >= 4 && minLon <= maxLon && minLat <= maxLat) {
      next.push({ ring: latLonRing, minLon, maxLon, minLat, maxLat });
    }
  }
  dynamicOccupiedPolygons = next;
}

export function clearDynamicOccupiedPolygonsForTests(): void {
  dynamicOccupiedPolygons = [];
}

/**
 * Checks whether a point lies behind the occupied side of the frontline
 * (Crimea, Kinburn Spit, occupied Luhansk/Donetsk/Zaporizhzhia/Kherson, plus live DeepStateMap polygons).
 */
export function isBehindOccupiedFrontline(lat: number, lon: number): boolean {
  // Crimea & Sea of Azov south
  if (lat < 46.20 && lon > 32.35) return true;
  // Occupied Kinburn Spit (south side of Dnipro-Buh estuary across from Ochakiv)
  if (lat >= 46.42 && lat <= 46.58 && lon >= 31.48 && lon <= 31.95) return true;
  // Deep Luhansk east of frontline
  if (lon > 38.28) return true;

  // Live DeepStateMap occupied / contested polygon gate
  for (const poly of dynamicOccupiedPolygons) {
    if (lon >= poly.minLon && lon <= poly.maxLon && lat >= poly.minLat && lat <= poly.maxLat) {
      if (isPointInPolygon(lat, lon, poly.ring)) return true;
    }
  }

  // Eastern frontline segment (lat 47.75 .. 50.00): check if point is east of frontline longitude at that latitude
  if (lat >= 47.75 && lat <= 50.00 && lon > 36.80) {
    for (let i = 0; i < FRONTLINE_POLYLINE.length - 1; i++) {
      const [lon1, lat1] = FRONTLINE_POLYLINE[i];
      const [lon2, lat2] = FRONTLINE_POLYLINE[i + 1];
      const minLat = Math.min(lat1, lat2);
      const maxLat = Math.max(lat1, lat2);
      if (lat >= minLat && lat <= maxLat) {
        const t = maxLat === minLat ? 0.5 : (lat - lat1) / (lat2 - lat1);
        const frontLon = lon1 + t * (lon2 - lon1);
        if (lon > frontLon + 0.05) return true;
      }
    }
  }

  // Occupied Sea of Azov coast / Mariupol / Novoazovsk / southern Donetsk sector
  if (lon >= 37.30 && lat < 47.78) return true;

  // Southern frontline segment (southern Donetsk, Zaporizhzhia & Left-Bank Kherson): check if point is south of frontline latitude
  if (lon >= 31.85 && lon <= 37.85 && lat < 48.35) {
    for (let i = 23; i < FRONTLINE_POLYLINE.length - 1; i++) {
      const [lon1, lat1] = FRONTLINE_POLYLINE[i];
      const [lon2, lat2] = FRONTLINE_POLYLINE[i + 1];
      const minLon = Math.min(lon1, lon2);
      const maxLon = Math.max(lon1, lon2);
      if (lon >= minLon && lon <= maxLon) {
        const t = maxLon === minLon ? 0.5 : (lon - lon1) / (lon2 - lon1);
        const frontLat = lat1 + t * (lat2 - lat1);
        if (lat < frontLat - 0.04) return true;
      }
    }
  }

  return false;
}

/**
 * Strict Ukraine-Only Access Control Gate:
 * Returns true ONLY if (lat, lon) is inside Ukraine's national borders
 * AND on the Ukrainian-controlled side of the frontline (excludes RF, RB, foreign countries, and occupied territory).
 */
export function isControlledUkraineLocation(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (!isInsideUkraineGeo(lat, lon)) return false;
  if (isBehindOccupiedFrontline(lat, lon)) return false;
  return true;
}

/**
 * Finds the closest frontline vertex to (lat, lon) so threat trajectories near the frontline
 * originate from the frontline into controlled Ukrainian territory.
 */
export function getNearestFrontlinePoint(lat: number, lon: number): { lat: number; lon: number; distKm: number } {
  let bestLat = 48.58;
  let bestLon = 37.84;
  let minD = Infinity;
  const latCos = Math.cos((lat * Math.PI) / 180) || 1;
  for (const [fLon, fLat] of FRONTLINE_POLYLINE) {
    const dKm = Math.hypot((fLat - lat) * 111.139, (fLon - lon) * 111.139 * latCos);
    if (dKm < minD) {
      minD = dKm;
      bestLat = fLat;
      bestLon = fLon;
    }
  }
  return { lat: bestLat, lon: bestLon, distKm: minD };
}
