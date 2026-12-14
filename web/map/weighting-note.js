// Shared by the map's stop charts and the trip planner.
for(const text of [
  'We compare trains of the same service type travelling between the same consecutive stops in the same direction. We multiply three weights to calculate the average and standard deviation of departure delays, changes during the ride and changes during station stops.',
  'Recency. Today’s reports have full weight. The weight falls evenly to half after 16 days and zero after 32 days. For future journeys we count back from today. For past journeys we count back from the selected service day.',
  'Departure. The same train number within 15 minutes of the scheduled departure gets 4× weight. Otherwise we use 3× within one hour, 2× within two hours and 1× for other times. We compare departures at each stop. The number identifies a scheduled service, not a physical train.',
  'Day of week. The same day gets 1.5×. Two different weekdays or two different weekend days get 1×. Comparing a weekday with a weekend day gets 0.5×.',
  'For example, for a Monday journey today, the same service last Monday gets about 4.7× weight (25/32 × 4 × 1.5).',
  'We start from the latest arrival or departure whose reported time has passed. A confirmed time takes priority for that stop and event. Otherwise we treat the reported time as an estimate. From there, we apply historical changes in delay and their uncertainty for each remaining stretch and stop.'
]){
  const paragraph=document.createElement('p')
  paragraph.textContent=text
  document.getElementById('weighting-note').append(paragraph)
}
