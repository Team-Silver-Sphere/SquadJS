import axios from 'axios';

/**
 * An axios request that always ends within `timeout` milliseconds. The timeout option of axios does not
 * limit an answer that arrives slowly in small parts.
 */
export async function requestWithTimeout(config, timeout) {
  const source = axios.CancelToken.source();
  const timer = setTimeout(() => source.cancel(`No answer within ${timeout} ms.`), timeout);
  try {
    return await axios.request({ ...config, cancelToken: source.token });
  } finally {
    clearTimeout(timer);
  }
}

export default function getWithTimeout(url, timeout) {
  return requestWithTimeout({ url }, timeout);
}
