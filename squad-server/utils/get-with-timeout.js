import axios from 'axios';

/**
 * axios.get() that always ends within `timeout` milliseconds. The timeout option of axios does not
 * limit an answer that arrives slowly in small parts.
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
