import {fixture} from "../tests/fixtures/api/fixture.mjs";
import {prepareWarehouse} from "../tests/fixtures/api/prepare.mjs";

const f = await fixture();
try { await prepareWarehouse(f); }
finally { await f.close(); }
