/**
 * USGS 3DEP lidar datasets for the counties ARX works (NC Phase 4, 2016–17).
 * `baseUrl` is the dataset's rockyweb folder: `<baseUrl>/<workunit>.vpc` is the STAC
 * tile index and `<baseUrl>/LAZ/<tile>.laz` the tiles. All are NAD83(2011) NC State
 * Plane US survey feet (EPSG:6543) with NAVD88 heights in feet.
 * Found via lib/usgs-3dep.ts (fetchUsgsLidarAvailability) on 2026-09-26.
 */
export type LidarDataset = {
  county: string
  workunit: string
  qualityLevel: string
  collectedEnd: string
  baseUrl: string
  /** Rough padded extent [minLng, minLat, maxLng, maxLat], only to skip index downloads for points far outside. */
  bbox: [number, number, number, number]
}

const ROCKYWEB = 'https://rockyweb.usgs.gov/vdelivery/Datasets/Staged/Elevation/LPC/Projects'

export const NC_LIDAR_DATASETS: LidarDataset[] = [
  { county: 'Cabarrus', workunit: 'NC_Phase4_Cabarrus_2016', qualityLevel: 'QL1', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/NC_Phase_4_CentralWestNC_GEIGER_A16/NC_Phase4_Cabarrus_2016`, bbox: [-80.87, 35.15, -80.32, 35.57] },
  { county: 'Rowan', workunit: 'NC_Phase4_Rowan_2017', qualityLevel: 'QL1', collectedEnd: '2017-10-30', baseUrl: `${ROCKYWEB}/USGS_LPC_NC_Phase4_Rowan_2017_LAS_2019`, bbox: [-80.83, 35.3, -80.15, 35.85] },
  { county: 'Mecklenburg', workunit: 'NC_Phase4_Mecklenburg_2016', qualityLevel: 'QL1', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/NC_Phase_4_CentralWestNC_GEIGER_A16/NC_Phase4_Mecklenburg_2016`, bbox: [-81.11, 34.95, -80.45, 35.57] },
  { county: 'Iredell', workunit: 'NC_Phase4_Iredell_2017', qualityLevel: 'QL1', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/NC_Phase4_2017_A17/NC_Phase4_Iredell_2017`, bbox: [-81.12, 35.53, -80.55, 36.05] },
  { county: 'Stanly', workunit: 'NC_Phase4_Stanly_2016', qualityLevel: 'QL1', collectedEnd: '2017-10-30', baseUrl: `${ROCKYWEB}/NC_Phase_4_CentralWestNC_GEIGER_A16/NC_Phase4_Stanly_2016`, bbox: [-80.67, 35.05, -80.02, 35.55] },
  { county: 'Union', workunit: 'NC_Phase4_Union_2016', qualityLevel: 'QL1', collectedEnd: '2017-10-30', baseUrl: `${ROCKYWEB}/NC_Phase_4_CentralWestNC_GEIGER_A16/NC_Phase4_Union_2016`, bbox: [-80.85, 34.77, -80.25, 35.27] },
  { county: 'Davidson', workunit: 'NC_Phase4_Davidson_2017', qualityLevel: 'QL2', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/NC_Phase4_2017_A17/NC_Phase4_Davidson_2017`, bbox: [-80.63, 35.53, -80.0, 36.05] },
  { county: 'Gaston', workunit: 'NC_Phase4_Gaston_2016', qualityLevel: 'QL1', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/NC_Phase_4_CentralWestNC_GEIGER_A16/NC_Phase4_Gaston_2016`, bbox: [-81.5, 35.05, -80.93, 35.45] },
  { county: 'Lincoln', workunit: 'NC_Phase4_Lincoln_2016', qualityLevel: 'QL1', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/USGS_LPC_NC_Phase4_Lincoln_2016_LAS_2019`, bbox: [-81.5, 35.27, -80.95, 35.72] },
  { county: 'Catawba', workunit: 'NC_Phase4_Catawba_2017', qualityLevel: 'QL1', collectedEnd: '2017-02-21', baseUrl: `${ROCKYWEB}/NC_Phase4_2017_A17/NC_Phase4_Catawba_2017`, bbox: [-81.45, 35.47, -80.9, 35.97] },
]

export const LIDAR_BUILDINGS_BUCKET = 'lidar-buildings'

export function lidarTileId(workunit: string, tileName: string): string {
  return `${workunit}/${tileName}`
}

export function lidarStoragePath(workunit: string, tileName: string): string {
  return `${workunit}/${tileName}.arxl.gz`
}
