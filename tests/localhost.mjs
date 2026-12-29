// Browsers send every *.localhost name to this machine by themselves; Node asks the system, and not every
// system knows them. Here Node answers as a browser does, whatever the machine.
import dns from 'node:dns'

const lookup = dns.lookup
dns.lookup = (name, options, done) => {
  if (!/\.localhost\.?$/i.test(name)) return lookup(name, options, done)
  const answer = done ?? options
  if (options?.all) process.nextTick(answer, null, [{ address: '127.0.0.1', family: 4 }])
  else process.nextTick(answer, null, '127.0.0.1', 4)
}
