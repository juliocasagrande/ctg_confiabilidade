// Ponto de entrada do Simulador FID para os consumidores existentes.
const { parseScenarioPayload, normalizeSharePermission } = require('./fidParametersRepository');
const { extractSagerEventDescription, getFidCatalogData, getFidSagerEvents, getFidSimulatorData, getFidStochasticData } = require('./fidOnsDataRepository');
const { listScenarios, getScenarioById, createScenario, updateScenario, updateScenarioMetadata, deleteScenario } = require('./fidScenarioRepository');
const { getScenarioAccess, listShareableUsers, getScenarioShares, updateScenarioShares, revokeScenarioShare } = require('./fidSharingRepository');
const { commitSimulatedEventsToPlanning } = require('./fidProductionRepository');

module.exports = {
  getFidStochasticData,
  getFidSimulatorData,
  getFidCatalogData,
  getFidSagerEvents,
  listScenarios,
  getScenarioById,
  getScenarioAccess,
  createScenario,
  updateScenario,
  updateScenarioMetadata,
  deleteScenario,
  listShareableUsers,
  getScenarioShares,
  updateScenarioShares,
  revokeScenarioShare,
  commitSimulatedEventsToPlanning,
  parseScenarioPayload,
  normalizeSharePermission,
  extractSagerEventDescription
};
