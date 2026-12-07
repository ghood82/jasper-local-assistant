import assert from 'node:assert/strict';
import { buildReleaseDependencyInventory } from './release-dependency-inventory.mjs';

const { inventory, notices } = await buildReleaseDependencyInventory({
  generatedAt: '2026-06-04T00:00:00.000Z',
});

assert.equal(inventory.schema, 'jasper.releaseDependencyInventory.v1');
assert(inventory.summary.totalPackages > 100, 'dependency inventory should include the package-lock dependency graph');
assert(inventory.summary.directRuntimeDependencies >= 10, 'dependency inventory should include direct runtime dependencies');
assert.equal(inventory.summary.unknownLicenseCount, 0, 'dependency inventory should not include unknown licenses');
assert.equal(inventory.summary.prohibitedLicenseCount, 0, 'dependency inventory should not include prohibited licenses');
assert(inventory.packages.some(pkg => pkg.name === 'react' && pkg.directType === 'runtime'), 'react runtime dependency should be present');
assert(inventory.packages.some(pkg => pkg.name === 'electron' && pkg.directType === 'development'), 'electron packaging dependency should be present');
const mapboxGl = inventory.packages.find(pkg => pkg.name === 'mapbox-gl');
assert.equal(mapboxGl, undefined, 'mapbox-gl should not ship in the commercial-ready dependency graph');
assert.match(notices, /Jasper Alpha Dependency Notices/);
assert.match(notices, /Package inventory:/);
assert.match(notices, /react@/);
assert.doesNotMatch(notices, /Mapbox TOS/);

console.log(JSON.stringify({
  ok: true,
  totalPackages: inventory.summary.totalPackages,
  runtimePackages: inventory.summary.runtimePackages,
  devPackages: inventory.summary.devPackages,
  reviewRequiredCount: inventory.summary.reviewRequiredCount,
}, null, 2));
