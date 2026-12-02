import {expect} from './lib/chai.js';

import * as api from "../api.mjs";

const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('api.mjs', function () {
  describe('newMonitor()', function () {
    it('should return a new monitor object when passing no preset', function () {
      const now = Date.now();

      for (const preset of [undefined, null, false, 0, 'x']) {
        expect(api.newMonitor(preset))
          .to.be.an('object')
          .that.satisfies((monitor) => {
            expect(monitor).to.have.property('id')
              .that.matches(REGEX_UUID);

            expect(monitor).to.have.property('createdAt')
              .that.closeTo(now, 500);

            return true;
          })
          .and.deep.includes({
            name: '',
            url: '',
            mode: 'static',
            selectorMode: 'first',
            selector: '',
            interval: 86400,
            intervalRandomDelay: 0,
            dynamicDelay: 0,
            actions: [{type: 'mark'}],
            enabled: true,
            groupId: '',
            content: null,
            contentHash: null,
            lastScanned: null,
            lastUpdated: null,
            lastError: null,
            updated: false,
          });
      }
    });
  });
});
