import axios from 'axios';

/**
 * axios.get() that always ends within `timeout` milliseconds. The timeout option of axios only counts
 * while the connection is open and silent, so it does not end a connection attempt without an answer.
 */
export default async function getWithTimeout(url, timeout) {
  const source = axios.CancelToken.source();
  const timer = setTimeout(() => source.cancel(`No answer within ${timeout} ms.`), timeout);
  try {
    return await axios.get(url, { cancelToken: source.token });
  } finally {
    clearTimeout(timer);
  }
}
