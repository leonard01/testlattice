# Public API examples

- Fake REST API · [official project](https://github.com/kasuken/fakerestapi) · [Swagger UI](https://fakerestapi.azurewebsites.net/index.html) · [current JSON](https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json)
- Swagger Petstore v3 · [official project](https://github.com/swagger-api/swagger-petstore) · [Swagger UI](https://petstore3.swagger.io/) · [current JSON](https://petstore3.swagger.io/api/v3/openapi.json)

Both services have independent operators. This folder is documentation and opt-in input for **API Testing → Example APIs and import help**. No scan, registration, run or approval happens when TestLattice starts.

## Fake REST API

A hosted practice service for application testing. Its [Authors controller](https://github.com/kasuken/fakerestapi/blob/53f21487c86fdd91bda223257d4ea538d7ce7d31/src/FakeRESTApi.Web/Controllers/AuthorsController.cs) returns the submitted model with HTTP 200 and makes no write. Never depend on a later GET reflecting a POST.

- Retrieved 20 December 2026 UTC. FakeRESTApi.Web V1, v1, OpenAPI 3.0.1.
- SHA-256 `c0367244f8cee7dd83856af17c4aa2027112cf77bc282047d613914804c32aa4`.
- No redistribution licence identified. Download the current JSON yourself or use the exact online import URL above. The reviewed document supplies no server. File base `https://fakerestapi.azurewebsites.net`.
- With explicit permission and `TESTLATTICE_FAKEREST=1`, use GET `/api/v1/Authors/{id}` with one numeric path parameter `id` from 1 to 10, or POST `/api/v1/Authors` with no parameters and exactly `{"id":1,"idBook":1,"firstName":"Test","lastName":"Lattice"}`. Up to 20 independent requests per approved execution. POST requires extra consent.

## Swagger Petstore v3

Swagger's sample pet store has a mutable shared environment. Records may be missing. Try the [offline review exercise](../../../docs/manual-testing/api-final.md) with the local snapshot and both public opt-ins unset. A documented 200 for `GET /pet/{petId}` cannot establish access or resource existence. Login omits a protected input. Neither operation can run on the public target. A ready design also needs a separate execution grant.

- Retrieved 20 December 2026 UTC. Version 1.0.27, OpenAPI 3.0.4.
- SHA-256 `00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82`.
- [Unmodified snapshot](petstore-v3.json) distributed under the contract's [Apache 2.0 licence](LICENSE-petstore.txt). See [provider terms](https://swagger.io/terms/). File base `https://petstore3.swagger.io/api/v3`.
- With permission and `TESTLATTICE_PETSTORE_READ=1`, one GET `/store/order/{orderId}` with numeric `orderId` 1 per approved execution. No POST.

## Import and consent

For a file, find `examples/api-specifications/public/petstore-v3.json` in your checkout or save an official JSON link unchanged. Choose **Specification file**, select the file, enter the provider base under **Override base URL** and click **Import specification**. For a fresh copy select **Import from an authorised HTTPS URL**, paste the exact current JSON URL and import. Check source and SHA-256 in the workspace. Stop and review changed terms or documents before sending anything.

Import and generation can show operations that cannot run. Both opt-ins default off. The server enforces checked HTTPS, one request at a time, one start per second shared with observations, no credentials, no caller headers, no retries and no redirects. Use a single review server. Respect any stricter provider restrictions or stop. The [warehouse](../../../docs/manual-testing/api-workspace.md) is the only scale demonstration.
