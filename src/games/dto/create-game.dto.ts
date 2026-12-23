import { ApiProperty } from '@nestjs/swagger';

export class CreateGameDto {
  @ApiProperty()
  uniqueId: string;

  @ApiProperty()
  awayTeamId: string;

  @ApiProperty()
  awayTeamShort: string;

  @ApiProperty()
  awayTeamLogo: string;

  @ApiProperty()
  awayTeamLogoDark: string;

  @ApiProperty()
  awayTeam: string;

  @ApiProperty()
  homeTeamId: string;

  @ApiProperty()
  homeTeamShort: string;

  @ApiProperty()
  homeTeam: string;

  @ApiProperty()
  homeTeamLogo: string;

  @ApiProperty()
  homeTeamLogoDark: string;

  @ApiProperty({ required: false, nullable: true })
  homeTeamScore: number | null;

  @ApiProperty({ required: false, nullable: true })
  awayTeamScore: number | null;

  @ApiProperty()
  arenaName: string;

  @ApiProperty()
  gameDate: string;

  @ApiProperty()
  teamSelectedId: string;

  @ApiProperty()
  urlLive: string;

  @ApiProperty()
  selectedTeam: boolean;

  @ApiProperty()
  league: string;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty()
  startTimeUTC: string;

  @ApiProperty()
  placeName: string;

  @ApiProperty({ default: new Date() })
  updateDate: string;

  @ApiProperty({ required: false })
  dataChangedAt?: string;

  @ApiProperty()
  gameStatus: string | null;

  @ApiProperty({ required: false, nullable: true })
  gamePeriod?: number;

  @ApiProperty({ required: false, nullable: true })
  gameEndType?: string;

  @ApiProperty({ required: false, nullable: true })
  seriesSummary?: string;

  @ApiProperty({ required: false, nullable: true })
  seriesStatus?: string;
}
