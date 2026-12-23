export enum League {
  NHL = 'NHL',
  NFL = 'NFL',
  NBA = 'NBA',
  MLB = 'MLB',
  MLS = 'MLS',
  PWHL = 'PWHL',
  WNBA = 'WNBA',
  NCAAF = 'NCAAF',
  NCAAB = 'NCAAB',
  NCCABB = 'NCCABB',
  WNCAAB = 'WNCAAB',
  NCAAMH = 'NCAAMH',
  NCAAWH = 'NCAAWH',
  NWSL = 'NWSL',
  'OLYMPICS-MEN' = 'OLYMPICS-MEN',
  'OLYMPICS-WOMEN' = 'OLYMPICS-WOMEN',
  // Minor college leagues - logos only, not stored in MongoDB
  NAIA = 'NAIA',
  NCAAD2 = 'NCAAD2',
  NCAAD3 = 'NCAAD3',
  USCAA = 'USCAA',
  NJCAA = 'NJCAA',
  NCCAA = 'NCCAA',
}

export enum CollegeLeague {
  NCAAF = 'NCAAF',
  NCAAB = 'NCAAB',
  NCCABB = 'NCCABB',
  WNCAAB = 'WNCAAB',
  NCAAMH = 'NCAAMH',
  NCAAWH = 'NCAAWH',
}

/** Mineur leagues - logos only, not stored in MongoDB */
export enum MinorLeague {
  NAIA = 'NAIA',
  NCAAD2 = 'NCAAD2',
  NCCAA = 'NCCAA',
}
