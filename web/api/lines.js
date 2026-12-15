function serviceClass(line){
  if(/^M[1-4]$/.test(line))return 'M'
  if(/^ICL/.test(line))return 'ICL'
  if(/^(IC|EC|ECE|ICE|RJ|083)$/.test(line))return 'IC'
  if(/^(RE|RA|RX|030|031|75|76|80[2-6])$/.test(line))return 'RE'
  if(/^(A|B|Bx|C|E|F|H)$/.test(line))return 'S'
  if(/^L[12]?$/.test(line))return 'LT'
  if(/^\d+R?$/.test(line))return 'LOK'
}
function filterClass(line){
  if(line.startsWith('Togbus'))return 'Bus'
  if(/^(EC|ECE|ICE|RJ|083)$/.test(line))return 'Intl'
  return serviceClass(line)
}
