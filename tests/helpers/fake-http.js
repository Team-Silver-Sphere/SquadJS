import axios from 'axios';

// Answers every axios request of a test without a network connection. `handler` gets the axios config
// and returns { status, data } with the raw body, throws, or returns a promise that never settles.
export function fakeHTTP(t, handler) {
  const original = axios.defaults.adapter;
  t.after(() => {
    axios.defaults.adapter = original;
  });
  axios.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      // Like the real adapter, a cancelled request is rejected.
      if (config.cancelToken) config.cancelToken.promise.then(reject);
      Promise.resolve()
        .then(() => handler(config))
        .then(({ status = 200, data }) => {
          const response = { status, statusText: '', headers: {}, config, data };
          if (status < 400) return resolve(response);
          reject(
            Object.assign(new Error(`Request failed with status code ${status}`), { response })
          );
        })
        .catch(reject);
    });
}
