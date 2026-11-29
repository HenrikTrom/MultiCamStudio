export function webHost(value = process.env.MCCS_LOCALHOST ?? 'false') {
  switch (value.trim().toLowerCase()) {
    case 'true': return '127.0.0.1';
    case 'false': return '0.0.0.0';
    default: throw new Error('MCCS_LOCALHOST must be true or false');
  }
}
